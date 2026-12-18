package com.moonbeam.reader

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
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

data class SafeHttpResult(
    val status: Int,
    val finalUrl: String,
    val contentType: String?,
    val headers: Map<String, String>,
    val bytes: ByteArray,
    val notModified: Boolean = false
)

/**
 * SSRF-safe HTTP(S) fetcher for DocSite and remote comic sources, mirroring src/main/sites/siteConnection.ts and siteSource.ts:
 * every hop re-validates the destination, redirects are followed manually, cross-origin redirects strip auth/cookie/etag,
 * and conditional GETs reuse stamps or ETags.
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
     * etag?, headers? (whitelisted JSONObject), maxBytes?, explicitLanOrigin?, sameOriginOnly?, allowedOrigin?, referer?.
     * Responses always carry `status` and `finalUrl`, so 404/410 reach the caller as structured results.
     */
    fun fetch(req: JSONObject): JSONObject {
        val taskId = optNonBlankString(req, "taskId")
        val method = req.optString("method", "GET").uppercase(Locale.ROOT)
        if (method != "GET" && method != "HEAD") throw SiteHttpException("EINVAL", "不支持的请求方法：$method")
        val maxBytes = req.optInt("maxBytes", DEFAULT_MAX_BYTES).coerceIn(1, MAX_BYTES_CAP)
        val explicitLanOrigin = optNonBlankString(req, "explicitLanOrigin")
        val sameOriginOnly = req.optBoolean("sameOriginOnly", false)
        val allowedOrigin = optNonBlankString(req, "allowedOrigin")
        val referer = optNonBlankString(req, "referer")
        val stamp = optNonBlankString(req, "stamp")
        val noDowngrade = req.optBoolean("noDowngrade", false)
        val start = URL(req.getString("url"))
        val conditional = parseStamp(stamp)
        val activeHeaders = filterWhitelistedHeaders(req.optJSONObject("headers"))
        if (referer != null && !activeHeaders.containsKey("Referer")) {
            activeHeaders["Referer"] = sanitizeHeaderVal(referer)
        }
        var activeEtag = optNonBlankString(req, "etag")?.let { sanitizeHeaderVal(it) }?.ifEmpty { null }
        var activeMethod = method
        if (taskId != null && cancelledTasks.contains(taskId)) throw SiteHttpException("ECANCELED", "已取消")

        run {
            var current = start
            for (hop in 0..MAX_REDIRECTS) {
                checkCancelled(taskId)
                if (noDowngrade && !current.protocol.equals("https", ignoreCase = true)) {
                    throw SiteHttpException("ERR_OUT_OF_SCOPE", "文档站禁止从 HTTPS 降级重定向到 HTTP")
                }
                checkHostSafety(current, explicitLanOrigin, taskId) { id -> id != null && cancelledTasks.contains(id) }
                if (sameOriginOnly && !sameOrigin(current, start, allowedOrigin)) {
                    throw SiteHttpException("ERR_OUT_OF_SCOPE", "请求超出文档站来源或路径范围")
                }
                val conn = current.openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = false
                conn.requestMethod = activeMethod
                conn.connectTimeout = CONNECT_TIMEOUT_MS
                conn.readTimeout = READ_TIMEOUT_MS
                conn.setRequestProperty("Accept-Encoding", "gzip")
                conn.setRequestProperty("User-Agent", activeHeaders["User-Agent"] ?: "MoonBeam-Android/${BuildConfig.VERSION_NAME}")
                for ((k, v) in activeHeaders) {
                    if (k != "User-Agent") conn.setRequestProperty(k, v)
                }
                if (conditional != null && conditional.url == current.toString()) {
                    if (conditional.kind == "etag") conn.setRequestProperty("If-None-Match", conditional.validator)
                    if (conditional.kind == "date") conn.setRequestProperty("If-Modified-Since", conditional.validator)
                } else if (activeEtag != null) {
                    conn.setRequestProperty("If-None-Match", activeEtag)
                }
                if (taskId != null) activeConnections.getOrPut(taskId) { CopyOnWriteArrayList() }.add(conn)
                try {
                    val code = conn.responseCode
                    checkCancelled(taskId)
                    if (code == 304 && ((conditional != null && conditional.url == current.toString()) || activeEtag != null)) {
                        return JSONObject().put("status", 304).put("notModified", true)
                            .put("stamp", stamp ?: "").put("finalUrl", current.toString())
                    }
                    if (code in REDIRECT_CODES) {
                        val location = conn.getHeaderField("Location")
                        if (!location.isNullOrBlank()) {
                            val next = URL(current, location)
                            if (originKey(next) != originKey(current)) {
                                activeHeaders.remove("Authorization")
                                activeHeaders.remove("Cookie")
                                activeHeaders.remove("X-API-Key")
                                activeEtag = null
                            }
                            if (code == 303 && activeMethod == "HEAD") {
                                activeMethod = "GET"
                            }
                            current = next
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
                    if (activeMethod == "HEAD") {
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

    /**
     * Fetches raw bytes with whitelisted headers (`Referer`, `User-Agent`, `Accept`, `Authorization`, `Cookie`),
     * SSRF host safety on every hop, and automatic stripping of `Authorization`, `Cookie`, and `If-None-Match`
     * whenever a redirect changes origin. Capped at `MAX_COMIC_PAGE_BYTES` (30MB).
     */
    fun fetchBytesWithHeaders(
        url: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        etag: String? = null,
        maxBytes: Int = MAX_COMIC_PAGE_BYTES,
        explicitLanOrigin: String? = null,
        taskId: String? = null,
        allowErrorBody: Boolean = false,
        body: String? = null,
        allowCustomHeaders: Boolean = false
    ): SafeHttpResult {
        val upperMethod = method.uppercase(Locale.ROOT)
        if (upperMethod != "GET" && upperMethod != "HEAD" && upperMethod != "POST") {
            throw SiteHttpException("EINVAL", "不支持的请求方法：$upperMethod")
        }
        val effectiveMaxBytes = maxBytes.coerceIn(1, MAX_BYTES_CAP)
        val start = try {
            URL(url)
        } catch (_: Exception) {
            throw SiteHttpException("ERR_UNSAFE_HOST", "请求地址格式无效")
        }
        val activeHeaders = filterWhitelistedHeaders(headers, allowCustomHeaders)
        var activeEtag = etag?.let { sanitizeHeaderVal(it) }?.ifEmpty { null }
        var activeMethod = upperMethod
        var activeBody: ByteArray? = if (upperMethod == "POST") body?.toByteArray(Charsets.UTF_8) else null
        if (taskId != null && cancelledTasks.contains(taskId)) throw SiteHttpException("ECANCELED", "已取消")

        var current = start
        for (hop in 0..MAX_REDIRECTS) {
            checkCancelled(taskId)
            checkHostSafety(current, explicitLanOrigin, taskId) { id -> id != null && cancelledTasks.contains(id) }
            val conn = current.openConnection() as HttpURLConnection
            conn.instanceFollowRedirects = false
            conn.requestMethod = activeMethod
            conn.connectTimeout = CONNECT_TIMEOUT_MS
            conn.readTimeout = READ_TIMEOUT_MS
            conn.setRequestProperty("Accept-Encoding", "gzip")
            conn.setRequestProperty("User-Agent", activeHeaders["User-Agent"] ?: "MoonBeam-Android/${BuildConfig.VERSION_NAME}")
            for ((k, v) in activeHeaders) {
                if (k != "User-Agent") conn.setRequestProperty(k, v)
            }
            if (activeEtag != null) {
                conn.setRequestProperty("If-None-Match", activeEtag)
            }
            val bodyBytes = activeBody
            if (bodyBytes != null) {
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(bodyBytes.size)
                if (!activeHeaders.containsKey("Content-Type")) conn.setRequestProperty("Content-Type", "application/json")
            }
            if (taskId != null) activeConnections.getOrPut(taskId) { CopyOnWriteArrayList() }.add(conn)
            try {
                bodyBytes?.let { conn.outputStream.use { out -> out.write(it) } }
                val code = conn.responseCode
                checkCancelled(taskId)
                val respHeaders = extractResponseHeaders(conn)
                if (code in REDIRECT_CODES) {
                    val location = conn.getHeaderField("Location")
                    if (!location.isNullOrBlank()) {
                        if (hop >= MAX_REDIRECTS) {
                            throw SiteHttpException("ETOOMANYREDIRECTS", "重定向次数过多")
                        }
                        val next = try {
                            URL(current, location)
                        } catch (_: Exception) {
                            throw SiteHttpException("ERR_UNSAFE_HOST", "重定向地址格式无效")
                        }
                        if (originKey(next) != originKey(current)) {
                            activeHeaders.keys.retainAll(CROSS_ORIGIN_KEPT_HEADERS)
                            activeEtag = null
                        }
                        if (activeMethod == "POST" && code in 301..303) {
                            activeMethod = "GET"
                            activeBody = null
                            activeHeaders.remove("Content-Type")
                        }
                        if (code == 303 && activeMethod == "HEAD") {
                            activeMethod = "GET"
                        }
                        current = next
                        continue
                    }
                }
                val contentType = conn.contentType?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)
                if (code == 304) {
                    return SafeHttpResult(
                        status = 304,
                        finalUrl = current.toString(),
                        contentType = contentType,
                        headers = respHeaders,
                        bytes = ByteArray(0),
                        notModified = true
                    )
                }
                if (activeMethod == "HEAD") {
                    return SafeHttpResult(
                        status = code,
                        finalUrl = current.toString(),
                        contentType = contentType,
                        headers = respHeaders,
                        bytes = ByteArray(0),
                        notModified = false
                    )
                }
                if (code !in 200..299) {
                    val errBytes = if (allowErrorBody) {
                        readStreamBounded(conn.errorStream, conn.contentEncoding, effectiveMaxBytes, taskId)
                    } else {
                        ByteArray(0)
                    }
                    return SafeHttpResult(
                        status = code,
                        finalUrl = current.toString(),
                        contentType = contentType,
                        headers = respHeaders,
                        bytes = errBytes,
                        notModified = false
                    )
                }
                val declared = conn.contentLengthLong
                if (declared > effectiveMaxBytes) throw SiteHttpException("EFBIG", "资源体积超过限制")
                val bytes = readBody(conn, effectiveMaxBytes, taskId)
                return SafeHttpResult(
                    status = code,
                    finalUrl = current.toString(),
                    contentType = contentType,
                    headers = respHeaders,
                    bytes = bytes,
                    notModified = false
                )
            } finally {
                activeConnections[taskId]?.remove(conn)
                conn.disconnect()
            }
        }
        throw SiteHttpException("ETOOMANYREDIRECTS", "重定向次数过多")
    }

    private fun extractResponseHeaders(conn: HttpURLConnection): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        conn.headerFields?.forEach { (k, vals) ->
            if (!k.isNullOrBlank() && !vals.isNullOrEmpty()) {
                out[k.lowercase(Locale.ROOT)] = vals.joinToString(", ")
            }
        }
        return out
    }

    private fun readStreamBounded(
        raw: InputStream?,
        contentEncoding: String?,
        maxBytes: Int,
        taskId: String?
    ): ByteArray {
        if (raw == null) return ByteArray(0)
        val encoding = contentEncoding?.lowercase(Locale.ROOT).orEmpty()
        val stream = try {
            if (encoding.contains("gzip")) GZIPInputStream(raw) else raw
        } catch (_: Exception) {
            raw
        }
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        stream.use { input ->
            while (true) {
                checkCancelled(taskId)
                val read = input.read(buffer)
                if (read == -1) break
                if (out.size() + read > maxBytes) throw SiteHttpException("EFBIG", "资源体积超过限制")
                out.write(buffer, 0, read)
            }
        }
        return out.toByteArray()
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
        const val MAX_COMIC_PAGE_BYTES = 30 * 1024 * 1024
        const val MAX_BYTES_CAP = MAX_COMIC_PAGE_BYTES
        private const val MAX_TRACKED_TASKS = 128

        private val SAFE_HEADER_WHITELIST = mapOf(
            "referer" to "Referer",
            "user-agent" to "User-Agent",
            "accept" to "Accept",
            "authorization" to "Authorization",
            "cookie" to "Cookie",
            "x-api-key" to "X-API-Key",
            "content-type" to "Content-Type"
        )
        private val CUSTOM_HEADER_NAME_RE = Regex("""^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$""")
        private val BLOCKED_CUSTOM_HEADERS = setOf(
            "host", "content-length", "transfer-encoding", "connection", "keep-alive",
            "proxy-authorization", "proxy-authenticate", "te", "trailer", "upgrade", "via", "accept-encoding"
        )
        private val CROSS_ORIGIN_KEPT_HEADERS = setOf("Referer", "User-Agent", "Accept", "Content-Type")
        private val CRLF_RE = Regex("[\\r\\n]+")

        private fun canonicalHeaderName(raw: String, allowCustomHeaders: Boolean): String? {
            val trimmed = raw.trim()
            val lower = trimmed.lowercase(Locale.ROOT)
            SAFE_HEADER_WHITELIST[lower]?.let { return it }
            return if (allowCustomHeaders && CUSTOM_HEADER_NAME_RE.matches(trimmed) && lower !in BLOCKED_CUSTOM_HEADERS) trimmed else null
        }

        fun sanitizeHeaderVal(raw: String): String =
            raw.replace(CRLF_RE, " ").trim()

        fun filterWhitelistedHeaders(raw: Map<String, String>?, allowCustomHeaders: Boolean = false): LinkedHashMap<String, String> {
            val out = LinkedHashMap<String, String>()
            if (raw == null) return out
            for ((k, v) in raw) {
                val canonical = canonicalHeaderName(k, allowCustomHeaders) ?: continue
                val cleaned = sanitizeHeaderVal(v)
                if (cleaned.isNotEmpty()) out[canonical] = cleaned
            }
            return out
        }

        fun filterWhitelistedHeaders(raw: JSONObject?, allowCustomHeaders: Boolean = false): LinkedHashMap<String, String> {
            val out = LinkedHashMap<String, String>()
            if (raw == null) return out
            val keys = raw.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (raw.isNull(k)) continue
                val v = raw.opt(k) as? String ?: continue
                val canonical = canonicalHeaderName(k, allowCustomHeaders) ?: continue
                val cleaned = sanitizeHeaderVal(v)
                if (cleaned.isNotEmpty()) out[canonical] = cleaned
            }
            return out
        }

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

        /** Null-safe string read: JSON null and blank values both become null, never the text "null". */
        fun optNonBlankString(obj: JSONObject, key: String): String? =
            if (obj.isNull(key)) null else obj.optString(key, "").ifBlank { null }

        private val FAKE_V4_NETS = listOf(InetAddress.getByName("198.18.0.0").address to 15)
        private val FAKE_V6_NETS = listOf(InetAddress.getByName("fc00::").address to 18)
        private val IPV4_LITERAL = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")
        private const val FAKE_IP_CACHE_TTL_MS = 5 * 60 * 1000L
        private const val FAKE_IP_CACHE_CAP = 256
        private val fakeIpSafeCache = ConcurrentHashMap<String, Pair<Boolean, Long>>()
        private val DOH_ENDPOINTS = listOf(
            "https://1.1.1.1/dns-query",
            "https://8.8.8.8/resolve",
            "https://223.5.5.5/resolve"
        )

        fun isIpLiteral(host: String): Boolean = IPV4_LITERAL.matches(host) || host.contains(':')

        /** Proxy/VPN Fake-IP answers, which the public check cannot tell from a private address. */
        fun isFakeIp(addr: InetAddress): Boolean {
            val bytes = normalizedBytes(addr)
            val nets = if (bytes.size == 4) FAKE_V4_NETS else FAKE_V6_NETS
            return nets.any { (net, bits) -> inCidr(bytes, net, bits) }
        }

        /**
         * Confirms a Fake-IP host by asking public DoH resolvers directly, bypassing the system proxy.
         * true = every answer is public, false = a non-public answer, null = no resolver answered (transient).
         */
        fun verifyPublicHostViaDoH(host: String, taskId: String?, isCancelled: (String?) -> Boolean): Boolean? {
            val encoded = java.net.URLEncoder.encode(host, "UTF-8")
            for (endpoint in DOH_ENDPOINTS) {
                if (isCancelled(taskId)) throw SiteHttpException("ECANCELED", "已取消")
                val body = try {
                    dohQuery("$endpoint?name=$encoded&type=A", taskId, isCancelled) ?: continue
                } catch (error: SiteHttpException) {
                    if (error.code == "ECANCELED") throw error
                    continue
                } catch (_: IOException) {
                    continue
                }
                val json = try {
                    JSONObject(body)
                } catch (_: Exception) {
                    continue
                }
                if (json.optInt("Status", -1) != 0) return false
                val answers = json.optJSONArray("Answer") ?: return false
                val ips = mutableListOf<InetAddress>()
                for (i in 0 until answers.length()) {
                    val entry = answers.optJSONObject(i) ?: continue
                    val type = entry.optInt("type", -1)
                    if (type != 1 && type != 28) continue
                    val ip = entry.optString("data", "")
                    if (!isIpLiteral(ip)) return false
                    ips.add(InetAddress.getByName(ip))
                }
                if (ips.isEmpty()) return false
                return ips.all { isPublicIp(it) }
            }
            return null
        }

        private fun dohQuery(url: String, taskId: String?, isCancelled: (String?) -> Boolean): String? {
            val conn = URL(url).openConnection() as HttpURLConnection
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 4_000
            conn.readTimeout = 5_000
            conn.setRequestProperty("Accept", "application/dns-json")
            try {
                if (isCancelled(taskId)) throw SiteHttpException("ECANCELED", "已取消")
                if (conn.responseCode != 200) return null
                return readLimited(conn.inputStream, 64 * 1024)
            } finally {
                conn.disconnect()
            }
        }

        private fun readLimited(stream: InputStream, maxBytes: Int): String {
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            stream.use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    if (out.size() + read > maxBytes) throw IOException("DoH 响应过大")
                    out.write(buffer, 0, read)
                }
            }
            return out.toString(Charsets.UTF_8.name())
        }

        private fun cachedFakeIpVerdict(host: String): Boolean? {
            val entry = fakeIpSafeCache[host] ?: return null
            if (System.currentTimeMillis() - entry.second > FAKE_IP_CACHE_TTL_MS) {
                fakeIpSafeCache.remove(host)
                return null
            }
            return entry.first
        }

        private fun rememberFakeIpVerdict(host: String, safe: Boolean) {
            if (fakeIpSafeCache.size >= FAKE_IP_CACHE_CAP) fakeIpSafeCache.clear()
            fakeIpSafeCache[host] = safe to System.currentTimeMillis()
        }

        /** Throws a descriptive SiteHttpException; ERR_DNS is transient and must not poison caches. */
        fun checkHostSafety(
            url: URL,
            explicitLanOrigin: String?,
            taskId: String? = null,
            isCancelled: (String?) -> Boolean = { false }
        ) {
            if (url.protocol != "http" && url.protocol != "https") throw SiteHttpException("ERR_UNSAFE_HOST", "请求地址格式无效")
            if (url.userInfo != null) throw SiteHttpException("ERR_UNSAFE_HOST", "请求地址格式无效")
            val cleanHost = url.host?.removePrefix("[")?.removeSuffix("]")?.takeIf { it.isNotBlank() }
                ?: throw SiteHttpException("ERR_UNSAFE_HOST", "请求地址格式无效")
            val addresses = try {
                InetAddress.getAllByName(cleanHost)
            } catch (_: Exception) {
                throw SiteHttpException("ERR_DNS", "无法解析域名 $cleanHost，请检查网络连接")
            }
            if (addresses.isEmpty()) throw SiteHttpException("ERR_DNS", "无法解析域名 $cleanHost，请检查网络连接")
            val explicit = explicitLanOrigin?.takeIf { it.isNotBlank() }?.lowercase(Locale.ROOT) == originKey(url)
            if (addresses.all { isPublicIp(it) || (explicit && isLanAddress(it)) }) return

            val denied = "仅支持公网域名或直接指定的局域网 IP 地址"
            if (!isIpLiteral(cleanHost) && addresses.any { isFakeIp(it) } && addresses.all { isPublicIp(it) || isFakeIp(it) }) {
                val lower = cleanHost.lowercase(Locale.ROOT)
                val cached = cachedFakeIpVerdict(lower)
                if (cached == true) return
                if (cached == false) throw SiteHttpException("ERR_UNSAFE_HOST", denied)
                when (verifyPublicHostViaDoH(cleanHost, taskId, isCancelled)) {
                    true -> {
                        rememberFakeIpVerdict(lower, true)
                        return
                    }
                    false -> {
                        rememberFakeIpVerdict(lower, false)
                        throw SiteHttpException("ERR_UNSAFE_HOST", denied)
                    }
                    null -> throw SiteHttpException("ERR_DNS", "代理/VPN 模式下无法校验 $cleanHost 的公网地址，请检查网络后重试")
                }
            }
            throw SiteHttpException("ERR_UNSAFE_HOST", denied)
        }

        /** Boolean view for callers that only need allow/deny (for example the render sandbox). */
        fun isHostSafe(url: URL, explicitLanOrigin: String?): Boolean =
            try {
                checkHostSafety(url, explicitLanOrigin)
                true
            } catch (_: SiteHttpException) {
                false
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
