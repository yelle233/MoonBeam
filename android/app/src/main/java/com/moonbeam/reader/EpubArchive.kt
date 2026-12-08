package com.moonbeam.reader

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * Pure-JVM EPUB extractor mirroring desktop src/main/epubArchive.ts (#68).
 * Reads the ZIP container safely, parses OPF metadata/spine, extracts cover and
 * chapter images, builds hierarchical Nav/NCX TOCs anchored onto epub-ch-* ids,
 * and writes the assembled { title, html, toc } JSON to <docId>-assets/book.json.
 */
data class ParsedEpubArchive(
    val title: String?,
    val html: String,
    val toc: JSONArray,
    val coverBytes: ByteArray?,
    val coverMime: String?,
    val extractedImages: Int
)

object EpubArchive {
    private const val MAX_ENTRY_BYTES = 25 * 1024 * 1024
    private const val MAX_TOTAL_BYTES = 150L * 1024 * 1024
    private const val MAX_ENTRIES = 4000
    // Bumped whenever extraction output changes so existing books are re-extracted on next open.
    private const val ARCHIVE_VERSION = 2
    private const val ARCHIVE_PREFIX = "{\"v\":$ARCHIVE_VERSION,"
    private val START_TAG_RE = Regex("""<[a-zA-Z][\w:.-]*(?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*\s*/?>""")

    fun isArchiveCurrent(bookJson: File): Boolean {
        return try {
            bookJson.inputStream().use { input ->
                val head = ByteArray(ARCHIVE_PREFIX.length)
                input.read(head) == head.size && String(head, Charsets.UTF_8) == ARCHIVE_PREFIX
            }
        } catch (_: Exception) {
            false
        }
    }
    private val IMAGE_EXTENSIONS = setOf(".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".avif")

    private data class ManifestItem(
        val id: String,
        val href: String,
        val archivePath: String,
        val mediaType: String,
        val properties: String
    )

    private fun isUnsafeArchivePath(name: String): Boolean {
        if (name.isEmpty()) return true
        if (name.contains("..")) return true
        if (name.startsWith("/") || name.startsWith("\\")) return true
        if (Regex("^[a-zA-Z]:").containsMatchIn(name)) return true
        return false
    }

    private fun readZipEntries(bytes: ByteArray): Map<String, ByteArray> {
        val entries = LinkedHashMap<String, ByteArray>()
        var totalBytes = 0L
        var count = 0
        ZipInputStream(ByteArrayInputStream(bytes)).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                val name = entry.name ?: continue
                if (name.endsWith("/")) continue
                if (name.startsWith("__MACOSX/") || name.endsWith(".DS_Store")) continue
                if (isUnsafeArchivePath(name)) continue
                if (++count > MAX_ENTRIES) throw IllegalArgumentException("EPUB 文件条目过多")
                if (entry.size > MAX_ENTRY_BYTES) continue
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(32 * 1024)
                var entryBytes = 0L
                var overflow = false
                while (true) {
                    val read = zis.read(buf)
                    if (read < 0) break
                    entryBytes += read
                    if (entryBytes > MAX_ENTRY_BYTES) { overflow = true; break }
                    totalBytes += read
                    if (totalBytes > MAX_TOTAL_BYTES) throw IllegalArgumentException("EPUB 解压体积过大")
                    out.write(buf, 0, read)
                }
                if (overflow) continue
                entries[name] = out.toByteArray()
            }
        }
        return entries
    }

    private fun decodeXmlEntities(text: String): String {
        var out = text
        out = Regex("&#x([0-9a-fA-F]+);").replace(out) { m ->
            try {
                val cp = m.groupValues[1].toInt(16)
                if (Character.isValidCodePoint(cp)) String(Character.toChars(cp)) else m.value
            } catch (_: Exception) {
                m.value
            }
        }
        out = Regex("&#(\\d+);").replace(out) { m ->
            try {
                val cp = m.groupValues[1].toInt(10)
                if (Character.isValidCodePoint(cp)) String(Character.toChars(cp)) else m.value
            } catch (_: Exception) {
                m.value
            }
        }
        return out.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
            .replace("&quot;", "\"").replace("&apos;", "'")
    }

    private fun stripXmlTags(text: String): String {
        return decodeXmlEntities(text.replace(Regex("<[^>]+>"), "")).trim()
    }

    private fun posixNormalize(p: String): String {
        val parts = ArrayDeque<String>()
        for (seg in p.split('/')) {
            when {
                seg.isEmpty() || seg == "." -> {}
                seg == ".." -> if (parts.isNotEmpty()) parts.removeLast()
                else -> parts.addLast(seg)
            }
        }
        return parts.joinToString("/")
    }

    private fun resolveRelative(baseDir: String, href: String): String {
        if (baseDir.isEmpty()) return posixNormalize(href)
        return posixNormalize("$baseDir/$href")
    }

    private fun lookupEntry(entries: Map<String, ByteArray>, archivePath: String): ByteArray? {
        entries[archivePath]?.let { return it }
        try {
            val decoded = Uri.decode(archivePath)
            if (decoded != archivePath) entries[decoded]?.let { return it }
        } catch (_: Exception) {}
        val lower = archivePath.lowercase()
        for ((key, value) in entries) {
            if (key.lowercase() == lower) return value
        }
        return null
    }

    private fun parseAttributes(tagSrc: String): Map<String, String> {
        val attrs = HashMap<String, String>()
        val re = Regex("""([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')""")
        for (m in re.findAll(tagSrc)) {
            attrs[m.groupValues[1].lowercase()] = decodeXmlEntities(m.groupValues[3].ifEmpty { m.groupValues[4] })
        }
        return attrs
    }

    fun sanitizeAnchorId(raw: String): String {
        return raw.replace(Regex("[^\\p{L}\\p{N}_-]+"), "-")
            .replace(Regex("-{2,}"), "-")
            .trim('-')
    }

    private fun sha1Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-1").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun convertCoverToPng(coverBytes: ByteArray, maxWidth: Int = 540, maxHeight: Int = 800): ByteArray? {
        var bitmap: Bitmap? = null
        var scaled: Bitmap? = null
        return try {
            bitmap = BitmapFactory.decodeByteArray(coverBytes, 0, coverBytes.size) ?: return null
            val scale = minOf(1f, maxWidth.toFloat() / bitmap.width, maxHeight.toFloat() / bitmap.height)
            scaled = if (scale >= 1f) bitmap else Bitmap.createScaledBitmap(
                bitmap,
                maxOf(1, Math.round(bitmap.width * scale)),
                maxOf(1, Math.round(bitmap.height * scale)),
                true
            )
            val out = java.io.ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        } catch (_: Exception) {
            null
        } finally {
            try {
                if (scaled != null && scaled !== bitmap) scaled.recycle()
                bitmap?.recycle()
            } catch (_: Exception) {}
        }
    }

    fun extractAndArchive(epubBytes: ByteArray, docId: String, filesDir: File): ParsedEpubArchive {
        val entries = readZipEntries(epubBytes)

        // --- OPF discovery via META-INF/container.xml ---
        var opfPath: String? = null
        lookupEntry(entries, "META-INF/container.xml")?.let { containerData ->
            val containerXml = String(containerData, Charsets.UTF_8)
            val rootfileTag = Regex("<rootfile\\b[^>]*>", RegexOption.IGNORE_CASE).find(containerXml)?.value
            if (rootfileTag != null) {
                val attrs = parseAttributes(rootfileTag)
                attrs["full-path"]?.let { opfPath = posixNormalize(it) }
            }
        }
        if (opfPath == null || !entries.containsKey(opfPath)) {
            opfPath = entries.keys.firstOrNull { it.lowercase().endsWith(".opf") }
        }
        val finalOpfPath = opfPath ?: throw IllegalArgumentException("无效的 EPUB：找不到 OPF 清单文件")
        val opfDir = if (finalOpfPath.contains('/')) finalOpfPath.substringBeforeLast('/') else ""
        val opfXml = String(entries.getValue(finalOpfPath), Charsets.UTF_8)

        // --- Metadata ---
        val titleMatch = Regex("<dc:title\\b[^>]*>([\\s\\S]*?)</dc:title>", RegexOption.IGNORE_CASE).find(opfXml)
        val title = titleMatch?.let { stripXmlTags(it.groupValues[1]).ifBlank { null } }

        // --- Manifest ---
        val manifestById = LinkedHashMap<String, ManifestItem>()
        val manifestBlock = Regex("<manifest\\b[^>]*>([\\s\\S]*?)</manifest>", RegexOption.IGNORE_CASE)
            .find(opfXml)?.groupValues?.get(1) ?: ""
        for (itemMatch in Regex("<item\\b[^>]*?/?>", RegexOption.IGNORE_CASE).findAll(manifestBlock)) {
            val attrs = parseAttributes(itemMatch.value)
            val id = attrs["id"] ?: continue
            val href = attrs["href"] ?: continue
            var archivePath = resolveRelative(opfDir, href)
            try {
                archivePath = resolveRelative(opfDir, Uri.decode(href))
            } catch (_: Exception) {}
            manifestById[id] = ManifestItem(
                id = id,
                href = href,
                archivePath = archivePath,
                mediaType = (attrs["media-type"] ?: "").lowercase(),
                properties = attrs["properties"] ?: ""
            )
        }
        fun findManifestByPath(archivePath: String): ManifestItem? {
            val lower = archivePath.lowercase()
            return manifestById.values.firstOrNull { it.archivePath.lowercase() == lower }
        }

        // --- Spine ---
        val spineBlockMatch = Regex("<spine\\b([^>]*)>([\\s\\S]*?)</spine>", RegexOption.IGNORE_CASE).find(opfXml)
        val spineTocId = spineBlockMatch?.let { parseAttributes("<spine ${it.groupValues[1]}>")["toc"] } ?: ""
        val spine = mutableListOf<ManifestItem>()
        val nonLinear = mutableListOf<ManifestItem>()
        if (spineBlockMatch != null) {
            for (refMatch in Regex("<itemref\\b[^>]*?/?>", RegexOption.IGNORE_CASE).findAll(spineBlockMatch.groupValues[2])) {
                val attrs = parseAttributes(refMatch.value)
                val item = attrs["idref"]?.let { manifestById[it] } ?: continue
                if (!item.mediaType.contains("xhtml") && !item.mediaType.contains("html")) continue
                if (!entries.containsKey(item.archivePath) && lookupEntry(entries, item.archivePath) == null) continue
                if ((attrs["linear"] ?: "yes").lowercase() == "no") nonLinear.add(item) else spine.add(item)
            }
        }
        if (spine.isEmpty()) spine.addAll(nonLinear)
        if (spine.isEmpty()) throw IllegalArgumentException("无效的 EPUB：spine 中没有可阅读的章节")

        // --- Cover detection (3 tiers) ---
        var coverBytes: ByteArray? = null
        var coverMime: String? = null
        fun coverFromItem(item: ManifestItem?): Boolean {
            if (item == null) return false
            if (item.mediaType.startsWith("image/")) {
                val data = lookupEntry(entries, item.archivePath) ?: return false
                coverBytes = data
                coverMime = item.mediaType
                return true
            }
            if (item.mediaType.contains("xhtml") || item.mediaType.contains("html")) {
                val data = lookupEntry(entries, item.archivePath) ?: return false
                val html = String(data, Charsets.UTF_8)
                val tagSrc = Regex("<img\\b[^>]*>", RegexOption.IGNORE_CASE).find(html)?.value
                    ?: Regex("<image\\b[^>]*>", RegexOption.IGNORE_CASE).find(html)?.value
                    ?: return false
                val attrs = parseAttributes(tagSrc)
                val href = attrs["src"] ?: attrs["href"] ?: attrs["xlink:href"] ?: return false
                val itemDir = if (item.archivePath.contains('/')) item.archivePath.substringBeforeLast('/') else ""
                val imgPath = resolveRelative(itemDir, href.substringBefore('#'))
                val imgData = lookupEntry(entries, imgPath) ?: return false
                val imgItem = findManifestByPath(imgPath)
                coverBytes = imgData
                coverMime = imgItem?.mediaType ?: "image/${imgPath.substringAfterLast('.', "png").lowercase()}"
                return true
            }
            return false
        }
        for (item in manifestById.values) {
            if (item.properties.split(Regex("\\s+")).contains("cover-image")) {
                if (coverFromItem(item)) break
            }
        }
        if (coverBytes == null) {
            for (metaMatch in Regex("<meta\\b[^>]*?/?>", RegexOption.IGNORE_CASE).findAll(opfXml)) {
                val attrs = parseAttributes(metaMatch.value)
                if ((attrs["name"] ?: "").lowercase() == "cover") {
                    val content = attrs["content"]
                    if (content != null && coverFromItem(manifestById[content])) break
                }
            }
        }
        if (coverBytes == null) {
            val coverRe = Regex("(^|/|[-_])cover", RegexOption.IGNORE_CASE)
            for (item in manifestById.values) {
                if (!item.mediaType.startsWith("image/")) continue
                if (coverRe.containsMatchIn(item.id) || coverRe.containsMatchIn(item.href)) {
                    if (coverFromItem(item)) break
                }
            }
        }

        // --- Asset output ---
        val assetsDir = File(filesDir, "$docId-assets")
        var assetsDirCreated = false
        fun ensureAssetsDir() {
            if (!assetsDirCreated) {
                assetsDir.mkdirs()
                assetsDirCreated = true
            }
        }
        val assetNameByPath = HashMap<String, String>()
        var extractedImages = 0
        fun archiveImage(archivePath: String): String? {
            assetNameByPath[archivePath]?.let { return it }
            val data = lookupEntry(entries, archivePath) ?: return null
            val ext = "." + archivePath.substringAfterLast('.', "").lowercase()
            if (ext !in IMAGE_EXTENSIONS) return null
            ensureAssetsDir()
            val digest = sha1Hex(archivePath.toByteArray(Charsets.UTF_8)).take(8)
            val baseName = archivePath.substringAfterLast('/').removeSuffix(archivePath.substringAfterLast('.', "")).trimEnd('.')
            val safeBase = baseName.replace(Regex("[^\\p{L}\\p{N}_-]+"), "-")
                .replace(Regex("-{2,}"), "-").take(60).ifBlank { "img" }
            val storedName = "$digest-$safeBase$ext"
            File(assetsDir, storedName).writeBytes(data)
            assetNameByPath[archivePath] = storedName
            extractedImages += 1
            return storedName
        }
        fun assetUrlFor(archivePath: String): String? {
            val stored = archiveImage(archivePath) ?: return null
            return "moonbeam-asset://files/$docId-assets/${Uri.encode(stored)}"
        }

        // --- Chapter assembly ---
        val chapterIdsSeen = mutableListOf<MutableSet<String>>()
        val htmlParts = mutableListOf<String>()
        val chapterArchivePaths = mutableListOf<String>()

        spine.forEachIndexed { i, chapter ->
            chapterArchivePaths.add(chapter.archivePath)
            val raw = lookupEntry(entries, chapter.archivePath)
            if (raw == null) {
                chapterIdsSeen.add(mutableSetOf())
                htmlParts.add("<div class=\"mb-epub-chapter-anchor${if (i > 0) " is-chapter-break" else ""}\" id=\"epub-ch-$i\" data-epub-chapter=\"$i\"></div>")
                return@forEachIndexed
            }
            var content = String(raw, Charsets.UTF_8)
            val chapterDir = if (chapter.archivePath.contains('/')) chapter.archivePath.substringBeforeLast('/') else ""

            val bodyMatch = Regex("<body\\b[^>]*>([\\s\\S]*?)</body>", RegexOption.IGNORE_CASE).find(content)
            content = if (bodyMatch != null) {
                bodyMatch.groupValues[1]
            } else {
                content.replace(Regex("<head\\b[^>]*>[\\s\\S]*?</head>", RegexOption.IGNORE_CASE), "")
                    .replace(Regex("</?(?:html|!DOCTYPE)[^>]*>", RegexOption.IGNORE_CASE), "")
            }
            content = content.replace(Regex("<script\\b[^>]*>[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), "")
            content = content.replace(Regex("<script\\b[^>]*?/?>", RegexOption.IGNORE_CASE), "")
            content = content.replace(Regex("<style\\b[^>]*>[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), "")
            content = content.replace(Regex("<link\\b[^>]*?/?>", RegexOption.IGNORE_CASE), "")
            content = content.replace(Regex("<meta\\b[^>]*?/?>", RegexOption.IGNORE_CASE), "")

            // Namespace element ids
            val idsInChapter = mutableSetOf<String>()
            // Only attributes of real tags are rewritten; id="..." in prose or code samples is text.
            val idAttr = Regex("\\sid\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", RegexOption.IGNORE_CASE)
            content = START_TAG_RE.replace(content) { tag ->
                val m = idAttr.find(tag.value) ?: return@replace tag.value
                val original = m.groupValues[2].ifEmpty { m.groupValues[3] }
                if (original.isEmpty()) return@replace tag.value
                val sanitized = sanitizeAnchorId(original)
                if (sanitized.isNotEmpty()) idsInChapter.add(sanitized)
                tag.value.replaceRange(m.range, " id=\"epub-ch-$i--$sanitized\"")
            }
            chapterIdsSeen.add(idsInChapter)

            // Single-image svg wrappers -> cover-wrap img
            content = Regex("<svg\\b[^>]*>(\\s*<image\\b[^>]*(?:/>|>\\s*</image>)\\s*)</svg>", RegexOption.IGNORE_CASE).replace(content) { m ->
                val imageTag = m.groupValues[1]
                if (Regex("<(?:path|rect|circle|line|text|ellipse|polygon|polyline|g|use)\\b", RegexOption.IGNORE_CASE).containsMatchIn(imageTag)) {
                    return@replace m.value
                }
                val attrs = parseAttributes(imageTag)
                val href = attrs["href"] ?: attrs["xlink:href"]
                if (href.isNullOrEmpty() || href.startsWith("#") || Regex("^(?:https?|data):", RegexOption.IGNORE_CASE).containsMatchIn(href)) {
                    return@replace m.value
                }
                val imgPath = resolveRelative(chapterDir, href.substringBefore('#'))
                val url = assetUrlFor(imgPath) ?: return@replace m.value
                "<p class=\"mb-epub-cover-wrap\"><img src=\"$url\" alt=\"\" /></p>"
            }

            // Rewrite <img src> to extracted asset URLs
            content = Regex("(<img\\b[^>]*?\\bsrc\\s*=\\s*)(\"([^\"]*)\"|'([^']*)')", RegexOption.IGNORE_CASE).replace(content) { m ->
                val src = m.groupValues[3].ifEmpty { m.groupValues[4] }
                if (src.isEmpty() || src.startsWith("#") || Regex("^(?:https?|data|moonbeam-asset):", RegexOption.IGNORE_CASE).containsMatchIn(src)) {
                    return@replace m.value
                }
                val imgPath = resolveRelative(chapterDir, src.substringBefore('#'))
                val url = assetUrlFor(imgPath) ?: return@replace m.value
                "${m.groupValues[1]}\"$url\""
            }

            htmlParts.add(
                "<div class=\"mb-epub-chapter-anchor${if (i > 0) " is-chapter-break" else ""}\" id=\"epub-ch-$i\" data-epub-chapter=\"$i\"></div>\n$content"
            )
        }

        // --- Cross-chapter internal link resolution ---
        val chapterPathToIndex = HashMap<String, Int>()
        chapterArchivePaths.forEachIndexed { idx, p -> chapterPathToIndex[p.lowercase()] = idx }
        fun resolveEpubHref(href: String, chapterDir: String, currentIndex: Int): String? {
            if (!href.startsWith("#") && Regex("^(?:https?|mailto|data|moonbeam-asset):", RegexOption.IGNORE_CASE).containsMatchIn(href)) return null
            var targetIndex = currentIndex
            val fragment: String
            if (href.startsWith("#")) {
                fragment = href.removePrefix("#")
            } else {
                val hashIdx = href.indexOf('#')
                val filePart = if (hashIdx >= 0) href.substring(0, hashIdx) else href
                fragment = if (hashIdx >= 0) href.substring(hashIdx + 1) else ""
                val targetPath = resolveRelative(chapterDir, filePart)
                var resolvedIndex = chapterPathToIndex[targetPath.lowercase()]
                if (resolvedIndex == null) {
                    try {
                        resolvedIndex = chapterPathToIndex[resolveRelative(chapterDir, Uri.decode(filePart)).lowercase()]
                    } catch (_: Exception) {}
                }
                if (resolvedIndex == null) return null
                targetIndex = resolvedIndex
            }
            if (fragment.isEmpty()) return "#epub-ch-$targetIndex"
            var decodedFragment = fragment
            try { decodedFragment = Uri.decode(fragment) } catch (_: Exception) {}
            val sanitized = sanitizeAnchorId(decodedFragment)
            if (sanitized.isNotEmpty() && chapterIdsSeen.getOrNull(targetIndex)?.contains(sanitized) == true) {
                return "#epub-ch-$targetIndex--$sanitized"
            }
            return "#epub-ch-$targetIndex"
        }
        val finalParts = htmlParts.mapIndexed { i, partHtml ->
            val chapter = spine.getOrNull(i) ?: return@mapIndexed partHtml
            val chapterDir = if (chapter.archivePath.contains('/')) chapter.archivePath.substringBeforeLast('/') else ""
            Regex("(<a\\b[^>]*?\\bhref\\s*=\\s*)(\"([^\"]*)\"|'([^']*)')", RegexOption.IGNORE_CASE).replace(partHtml) { m ->
                val href = m.groupValues[3].ifEmpty { m.groupValues[4] }
                val resolved = resolveEpubHref(href, chapterDir, i) ?: return@replace m.value
                "${m.groupValues[1]}\"$resolved\""
            }
        }

        // --- Hierarchical TOC: EPUB3 nav first, NCX fallback ---
        data class RawTocEntry(val href: String, val title: String, val level: Int, val baseDir: String)
        val rawToc = mutableListOf<RawTocEntry>()

        val navItem = manifestById.values.firstOrNull { it.properties.split(Regex("\\s+")).contains("nav") }
        if (navItem != null) {
            val navData = lookupEntry(entries, navItem.archivePath)
            if (navData != null) {
                val navHtml = String(navData, Charsets.UTF_8)
                val navDir = if (navItem.archivePath.contains('/')) navItem.archivePath.substringBeforeLast('/') else ""
                var navBlock: String? = null
                var firstNavWithOl: String? = null
                for (navMatch in Regex("<nav\\b[^>]*>[\\s\\S]*?</nav>", RegexOption.IGNORE_CASE).findAll(navHtml)) {
                    val block = navMatch.value
                    if (firstNavWithOl == null && Regex("<ol\\b", RegexOption.IGNORE_CASE).containsMatchIn(block)) firstNavWithOl = block
                    if (Regex("epub:type\\s*=\\s*[\"'][^\"']*\\btoc\\b", RegexOption.IGNORE_CASE).containsMatchIn(block)) {
                        navBlock = block
                        break
                    }
                }
                navBlock = navBlock ?: firstNavWithOl
                if (navBlock != null) {
                    val tokenRe = Regex("<(ol|li)\\b[^>]*>|</(ol|li)>|<a\\b[^>]*>[\\s\\S]*?</a>", RegexOption.IGNORE_CASE)
                    var depth = 0
                    for (token in tokenRe.findAll(navBlock)) {
                        val full = token.value
                        val openTag = token.groupValues[1]
                        val closeTag = token.groupValues[2]
                        when {
                            openTag.isNotEmpty() -> if (openTag.lowercase() == "li") depth += 1
                            closeTag.isNotEmpty() -> if (closeTag.lowercase() == "li") depth = maxOf(0, depth - 1)
                            full.startsWith("<a", ignoreCase = true) -> {
                                val aOpen = Regex("^<a\\b[^>]*>", RegexOption.IGNORE_CASE).find(full)?.value ?: ""
                                val attrs = parseAttributes(aOpen)
                                val href = attrs["href"] ?: ""
                                val inner = full.replace(Regex("^<a\\b[^>]*>", RegexOption.IGNORE_CASE), "")
                                    .replace(Regex("</a>$", RegexOption.IGNORE_CASE), "")
                                val text = stripXmlTags(inner)
                                if (href.isNotEmpty() && text.isNotEmpty()) {
                                    rawToc.add(RawTocEntry(href, text, minOf(4, maxOf(1, depth)), navDir))
                                }
                            }
                        }
                    }
                }
            }
        }

        if (rawToc.isEmpty()) {
            var ncxItem: ManifestItem? = if (spineTocId.isNotEmpty()) manifestById[spineTocId] else null
            if (ncxItem == null) {
                ncxItem = manifestById.values.firstOrNull { it.mediaType == "application/x-dtbncx+xml" }
            }
            if (ncxItem != null) {
                val ncxData = lookupEntry(entries, ncxItem.archivePath)
                if (ncxData != null) {
                    val ncxXml = String(ncxData, Charsets.UTF_8)
                    val ncxDir = if (ncxItem.archivePath.contains('/')) ncxItem.archivePath.substringBeforeLast('/') else ""
                    val tokenRe = Regex("<navPoint\\b[^>]*>|</navPoint>|<text\\b[^>]*>([\\s\\S]*?)</text>|<content\\b[^>]*?/?>", RegexOption.IGNORE_CASE)
                    data class Frame(var label: String, var src: String, val depth: Int, val openPos: Int)
                    val frames = ArrayDeque<Frame>()
                    val emitted = mutableListOf<Frame>()
                    for (token in tokenRe.findAll(ncxXml)) {
                        val full = token.value
                        val frame = frames.lastOrNull()
                        when {
                            full.startsWith("<navPoint", ignoreCase = true) ->
                                frames.addLast(Frame("", "", frames.size + 1, token.range.first))
                            full.startsWith("</navPoint>", ignoreCase = true) -> {
                                val done = if (frames.isNotEmpty()) frames.removeLast() else null
                                if (done != null && done.label.isNotEmpty() && done.src.isNotEmpty()) emitted.add(done)
                            }
                            full.startsWith("<text", ignoreCase = true) ->
                                if (frame != null && frame.label.isEmpty()) frame.label = stripXmlTags(token.groupValues[1])
                            full.startsWith("<content", ignoreCase = true) -> {
                                val attrs = parseAttributes(full)
                                val src = attrs["src"]
                                if (frame != null && frame.src.isEmpty() && !src.isNullOrEmpty()) frame.src = src
                            }
                        }
                    }
                    emitted.sortBy { it.openPos }
                    for (item in emitted) {
                        rawToc.add(RawTocEntry(item.src, item.label, minOf(4, maxOf(1, item.depth)), ncxDir))
                    }
                }
            }
        }

        // Map raw TOC entries onto epub-ch-* anchors
        val toc = JSONArray()
        val seenKeys = mutableSetOf<String>()
        for (entry in rawToc) {
            val hashIdx = entry.href.indexOf('#')
            val filePart = if (hashIdx >= 0) entry.href.substring(0, hashIdx) else entry.href
            val fragment = if (hashIdx >= 0) entry.href.substring(hashIdx + 1) else ""
            if (filePart.isEmpty()) continue
            val targetPath = resolveRelative(entry.baseDir, filePart)
            var targetIndex = chapterPathToIndex[targetPath.lowercase()]
            if (targetIndex == null) {
                try {
                    targetIndex = chapterPathToIndex[resolveRelative(entry.baseDir, Uri.decode(filePart)).lowercase()]
                } catch (_: Exception) {}
            }
            if (targetIndex == null) continue
            var anchorId = "epub-ch-$targetIndex"
            if (fragment.isNotEmpty()) {
                var decodedFragment = fragment
                try { decodedFragment = Uri.decode(fragment) } catch (_: Exception) {}
                val sanitized = sanitizeAnchorId(decodedFragment)
                if (sanitized.isNotEmpty() && chapterIdsSeen.getOrNull(targetIndex)?.contains(sanitized) == true) {
                    anchorId = "epub-ch-$targetIndex--$sanitized"
                }
            }
            val dedupeKey = "$anchorId|${entry.title}"
            if (dedupeKey in seenKeys) continue
            seenKeys.add(dedupeKey)
            toc.put(JSONObject().apply {
                put("id", anchorId)
                put("title", entry.title)
                put("level", entry.level)
            })
        }

        val payload = JSONObject().apply {
            put("title", title ?: JSONObject.NULL)
            put("html", finalParts.joinToString("\n"))
            put("toc", toc)
        }
        ensureAssetsDir()
        File(assetsDir, "book.json").writeText(ARCHIVE_PREFIX + payload.toString().substring(1), Charsets.UTF_8)

        return ParsedEpubArchive(
            title = title,
            html = payload.getString("html"),
            toc = toc,
            coverBytes = coverBytes,
            coverMime = coverMime,
            extractedImages = extractedImages
        )
    }
}
