package com.moonbeam.reader

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URL
import java.security.MessageDigest
import java.util.Collections
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.GZIPInputStream

class SiteHttpException(val code: String, message: String) : IOException(message)

/**
 * SSRF-safe HTTP(S) fetcher for DocSite sources, mirroring src/main/sites/siteConnection.ts and siteSource.ts:
 * every hop re-validates the destination, redirects are followed manually, and conditional GETs reuse stamps.
 */
class SiteHttpClient {
    private val activeConnections = ConcurrentHashMap<String, CopyOnWriteArrayList<HttpURLConnection>>()
    private val cancelledTasks = newBoundedTaskSet()

    fun cancelTask(taskId: String) {
        cancelledTasks.add(taskId)
        activeConnections.remove(taskId)?.forEach { runCatching { it.disconnect() } }
    }

    /** Forgets a finished task so its cancellation state and connection list do not outlive the run. */
    fun clearTask(taskId: String) {
        cancelledTasks.remove(taskId)
        activeConnections.remove(taskId)
    }

    /**
     * Request shape: taskId?, url, method (GET|HEAD), stamp? (JSON `[url, "etag"|"date"|"hash", validator]`),
     * maxBytes?, explicitLanOrigin?, sameOriginOnly?, allowedOrigin?, referer?.
     * Responses always carry `status` and `finalUrl`, so 404/410 reach the caller as structured results.
     */
    fun fetch(req: JSONObject): JSONObject {
        val taskId = req.optString("taskId", "").ifBlank { null }
        val method = req.optString("method", "GET").uppercase(Locale.ROOT)
        if (method != "GET" && method != "HEAD") throw SiteHttpException("EINVAL", "不支持的请求方法：$method")
        val maxBytes = req.optInt("maxBytes", DEFAULT_MAX_BYTES).coerceIn(1, MAX_BYTES_CAP)
        val explicitLanOrigin = req.optString("explicitLanOrigin", "").ifBlank { null }
        val sameOriginOnly = req.optBoolean("sameOriginOnly", false)
        val allowedOrigin = req.optString("allowedOrigin", "").ifBlank { null }
        val referer = req.optString("referer", "").ifBlank { null }
        val stamp = req.optString("stamp", "").ifBlank { null }
        val start = URL(req.getString("url"))
        val conditional = parseStamp(stamp)
        if (taskId != null && cancelledTasks.contains(taskId)) throw SiteHttpException("ECANCELED", "已取消")

        run {
            var current = start
            for (hop in 0..MAX_REDIRECTS) {
                checkCancelled(taskId)
                if (!isHostSafe(current, explicitLanOrigin)) {
                    throw SiteHttpException("ERR_UNSAFE_HOST", "请求地址不在允许的范围内")
                }
                if (sameOriginOnly && !sameOrigin(current, start, allowedOrigin)) {
                    throw SiteHttpException("ERR_OUT_OF_SCOPE", "请求超出文档站来源或路径范围")
                }
                val conn = current.openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = false
                conn.requestMethod = method
                conn.connectTimeout = CONNECT_TIMEOUT_MS
                conn.readTimeout = READ_TIMEOUT_MS
                conn.setRequestProperty("Accept-Encoding", "gzip")
                conn.setRequestProperty("User-Agent", "MoonBeam-Android/${BuildConfig.VERSION_NAME}")
                if (referer != null) conn.setRequestProperty("Referer", referer)
                if (conditional != null && conditional.url == current.toString()) {
                    if (conditional.kind == "etag") conn.setRequestProperty("If-None-Match", conditional.validator)
                    if (conditional.kind == "date") conn.setRequestProperty("If-Modified-Since", conditional.validator)
                }
                if (taskId != null) activeConnections.getOrPut(taskId) { CopyOnWriteArrayList() }.add(conn)
                try {
                    val code = conn.responseCode
                    checkCancelled(taskId)
                    if (code == 304 && conditional != null && conditional.url == current.toString()) {
                        return JSONObject().put("status", 304).put("notModified", true)
                            .put("stamp", stamp).put("finalUrl", current.toString())
                    }
                    if (code in REDIRECT_CODES) {
                        val location = conn.getHeaderField("Location")
                        if (!location.isNullOrBlank()) {
                            current = URL(current, location)
                            continue
                        }
                    }
                    if (code == 404 || code == 410) {
                        return JSONObject().put("status", code).put("notModified", false)
                            .put("errorCode", "ENOENT").put("finalUrl", current.toString())
                    }
                    if (code !in 200..299) {
                        return JSONObject().put("status", code).put("notModified", false)
                            .put("errorCode", "HTTP_$code").put("finalUrl", current.toString())
                    }
                    val contentType = conn.contentType?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)
                    if (method == "HEAD") {
                        return JSONObject().put("status", code).put("notModified", false)
                            .put("stamp", "").put("contentType", contentType ?: JSONObject.NULL)
                            .put("finalUrl", current.toString())
                    }
                    val declared = conn.contentLengthLong
                    if (declared > maxBytes) throw SiteHttpException("EFBIG", "文档站资源过大")
                    val bytes = readBody(conn, maxBytes, taskId)
                    val validator = conn.getHeaderField("ETag")?.let { arrayOf("etag", it) }
                        ?: conn.getHeaderField("Last-Modified")?.let { arrayOf("date", it) }
                        ?: arrayOf("hash", sha256Hex(bytes))
                    val newStamp = JSONArray().put(current.toString()).put(validator[0]).put(validator[1]).toString()
                    return JSONObject().put("status", code).put("notModified", false)
                        .put("stamp", newStamp).put("contentType", contentType ?: JSONObject.NULL)
                        .put("bytesBase64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                        .put("finalUrl", current.toString())
                } finally {
                    activeConnections[taskId]?.remove(conn)
                    conn.disconnect()
                }
            }
            throw SiteHttpException("ETOOMANYREDIRECTS", "重定向次数过多")
        }
    }

    private fun checkCancelled(taskId: String?) {
        if (taskId != null && cancelledTasks.contains(taskId)) throw SiteHttpException("ECANCELED", "已取消")
    }

    private fun readBody(conn: HttpURLConnection, maxBytes: Int, taskId: String?): ByteArray {
        val raw = conn.inputStream
        val encoding = conn.contentEncoding?.lowercase(Locale.ROOT).orEmpty()
        val stream = if (encoding.contains("gzip")) GZIPInputStream(raw) else raw
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        stream.use { input ->
            while (true) {
                checkCancelled(taskId)
                val read = input.read(buffer)
                if (read == -1) break
                if (out.size() + read > maxBytes) throw SiteHttpException("EFBIG", "文档站资源过大")
                out.write(buffer, 0, read)
            }
        }
        return out.toByteArray()
    }

    private data class Conditional(val url: String, val kind: String, val validator: String)

    private fun parseStamp(stamp: String?): Conditional? {
        if (stamp == null) return null
        return try {
            val arr = JSONArray(stamp)
            if (arr.length() < 3) null else Conditional(arr.getString(0), arr.getString(1), arr.getString(2))
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        const val DEFAULT_MAX_BYTES = 16 * 1024 * 1024
        const val MAX_BYTES_CAP = 20 * 1024 * 1024
        private const val MAX_TRACKED_TASKS = 128

        /** Cancelled-task ids, bounded so a long session cannot grow it without limit. */
        fun newBoundedTaskSet(): MutableSet<String> =
            Collections.synchronizedSet(Collections.newSetFromMap(object : LinkedHashMap<String, Boolean>() {
                override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?): Boolean =
                    size > MAX_TRACKED_TASKS
            }))
        private const val MAX_REDIRECTS = 5
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 20_000
        private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)

        private val BLOCKED_V4 = listOf(
            "0.0.0.0" to 8, "10.0.0.0" to 8, "100.64.0.0" to 10, "127.0.0.0" to 8, "169.254.0.0" to 16,
            "172.16.0.0" to 12, "192.0.0.0" to 24, "192.0.2.0" to 24, "192.88.99.0" to 24, "192.168.0.0" to 16,
            "198.18.0.0" to 15, "198.51.100.0" to 24, "203.0.113.0" to 24, "224.0.0.0" to 4, "240.0.0.0" to 4
        )
        private val BLOCKED_V6 = listOf(
            "::" to 128, "::1" to 128, "fc00::" to 7, "fe80::" to 10, "ff00::" to 8, "2001:db8::" to 32
        )
        private val BLOCKED_V4_NETS = BLOCKED_V4.map { (addr, bits) -> InetAddress.getByName(addr).address to bits }
        private val BLOCKED_V6_NETS = BLOCKED_V6.map { (addr, bits) -> InetAddress.getByName(addr).address to bits }

        fun originKey(url: URL): String {
            val port = url.port
            val defaultPort = if (url.protocol.equals("https", true)) 443 else 80
            val portPart = if (port == -1 || port == defaultPort) "" else ":$port"
            return "${url.protocol.lowercase(Locale.ROOT)}://${url.host.lowercase(Locale.ROOT)}$portPart"
        }

        private fun sameOrigin(a: URL, b: URL, allowedOrigin: String?): Boolean {
            val key = originKey(a)
            return key == originKey(b) || (allowedOrigin != null && key == allowedOrigin.lowercase(Locale.ROOT))
        }

        private fun inCidr(address: ByteArray, net: ByteArray, prefix: Int): Boolean {
            if (address.size != net.size) return false
            var bits = prefix
            for (i in address.indices) {
                if (bits <= 0) return true
                val mask = if (bits >= 8) 0xFF else (0xFF shl (8 - bits)) and 0xFF
                if ((address[i].toInt() and mask) != (net[i].toInt() and mask)) return false
                bits -= 8
            }
            return true
        }

        private fun normalizedBytes(addr: InetAddress): ByteArray {
            val raw = addr.address
            if (addr is Inet6Address && raw.size == 16 && isMappedV4(raw)) return raw.copyOfRange(12, 16)
            return raw
        }

        private fun isMappedV4(raw: ByteArray): Boolean {
            for (i in 0 until 10) if (raw[i].toInt() != 0) return false
            return raw[10].toInt() == 0xFF.toByte().toInt() && raw[11].toInt() == 0xFF.toByte().toInt()
        }

        /** Public-routable addresses only, per the Desktop blocklist. */
        fun isPublicIp(addr: InetAddress): Boolean {
            val bytes = normalizedBytes(addr)
            val nets = if (bytes.size == 4) BLOCKED_V4_NETS else BLOCKED_V6_NETS
            return nets.none { (net, bits) -> inCidr(bytes, net, bits) }
        }

        /** Loopback, private, and link-local ranges that a user-declared LAN origin may reach. */
        private fun isLanAddress(addr: InetAddress): Boolean =
            addr.isLoopbackAddress || addr.isSiteLocalAddress || addr.isLinkLocalAddress ||
                (addr is Inet6Address && (normalizedBytes(addr).size == 16) && (addr.address[0].toInt() and 0xFE) == 0xFC)

        fun isHostSafe(url: URL, explicitLanOrigin: String?): Boolean {
            if (url.protocol != "http" && url.protocol != "https") return false
            if (url.userInfo != null) return false
            val host = url.host?.takeIf { it.isNotBlank() } ?: return false
            val addresses = try {
                InetAddress.getAllByName(host.removePrefix("[").removeSuffix("]"))
            } catch (_: Exception) {
                return false
            }
            if (addresses.isEmpty()) return false
            val explicit = explicitLanOrigin?.takeIf { it.isNotBlank() }?.lowercase(Locale.ROOT) == originKey(url)
            return addresses.all { isPublicIp(it) || (explicit && isLanAddress(it)) }
        }

        fun sha256Hex(data: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }

        private val IMAGE_MIMES = listOf("image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/svg+xml")
        private val SVG_PREFIX_RE = Regex(
            """^(?:<\?xml\s[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg(?:\s+[^>\[<]*)?\s*(?:\[[\s\S]*?\]\s*)?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s/>])""",
            RegexOption.IGNORE_CASE
        )

        private fun ascii(bytes: ByteArray, start: Int, length: Int): String {
            val end = minOf(bytes.size, start + length)
            val sb = StringBuilder()
            for (i in start until end) sb.append((bytes[i].toInt() and 0xFF).toChar())
            return sb.toString()
        }

        /** Mirrors imageExtension in src/shared/sites/siteImage.ts; throws for signatures that do not match. */
        fun imageExtension(mime: String, bytes: ByteArray): String {
            val head = ascii(bytes, 0, 12)
            when (mime) {
                "image/png" -> if (head.startsWith("\u0089PNG\r\n\u001a\n")) return ".png"
                "image/jpeg" -> if (head.startsWith("\u00ff\u00d8\u00ff")) return ".jpg"
                "image/gif" -> if (Regex("^GIF8[79]a").containsMatchIn(head)) return ".gif"
                "image/webp" -> if (head.startsWith("RIFF") && ascii(bytes, 8, 4) == "WEBP") return ".webp"
                "image/bmp" -> if (head.startsWith("BM")) return ".bmp"
                "image/svg+xml" -> {
                    val prefix = String(bytes, 0, minOf(8192, bytes.size), Charsets.UTF_8)
                        .removePrefix("\uFEFF").trimStart()
                    if (SVG_PREFIX_RE.containsMatchIn(prefix)) return ".svg"
                }
            }
            throw IllegalArgumentException("不支持的图片内容：$mime")
        }

        fun detectImageMime(bytes: ByteArray): String? {
            for (mime in IMAGE_MIMES) {
                try {
                    imageExtension(mime, bytes)
                    return mime
                } catch (_: IllegalArgumentException) {
                    // try next signature
                }
            }
            return null
        }
    }
}
