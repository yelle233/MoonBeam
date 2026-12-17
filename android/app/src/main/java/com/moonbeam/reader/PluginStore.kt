package com.moonbeam.reader

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.ZipInputStream

/**
 * Native Android equivalent of desktop src/main/pluginManager.ts:
 * safe plugin install/update/permission-proxying for the WebView plugin runtime.
 */
class PluginStore(
    private val context: Context,
    rootDir: File,
    private val settingsStore: SettingsStore
) {
    private fun JSONObject.optStr(key: String, fallback: String = ""): String =
        if (!has(key) || isNull(key)) fallback else (opt(key) as? String ?: fallback)

    private val pluginsDir: File = File(rootDir, "plugins").apply { mkdirs() }
    private val lastMarketEntries = java.util.concurrent.ConcurrentHashMap<String, JSONObject>()
    private val configDir: File = File(pluginsDir, "configs").apply { mkdirs() }
    private val registryFile: File = File(pluginsDir, "installed.json")
    private val activePluginAiStreams = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    companion object {
        private const val MAX_PLUGIN_ASSET_BYTES = 512 * 1024
        private const val MAX_PLUGIN_ZIP_BYTES = 2 * 1024 * 1024
        private const val MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024
        private const val MAX_PROXY_RESPONSE_BYTES = 1024 * 1024
        private const val MAX_PROXY_BINARY_BYTES = 4 * 1024 * 1024
        private const val MAX_PLUGIN_IMAGE_DATA_URL_CHARS = 10 * 1024 * 1024
        private const val DEFAULT_PROXY_TIMEOUT_MS = 15_000
        private const val MAX_REMOTE_PROXY_TIMEOUT_MS = 30_000
        private const val MAX_LOCAL_PROXY_TIMEOUT_MS = 120_000
        private const val DEFAULT_REGISTRY_URL =
            "https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json"
        private const val CDN_REGISTRY_URL =
            "https://cdn.jsdelivr.net/gh/yelle233/MoonBeam-Plugins@main/registry.json"

        private val ALLOWED_PERMISSIONS = setOf(
            "ui:popover", "ui:panel", "ui:styles", "ui:commands",
            "markdown:transform", "notes:export", "network:fetch", "ai:chat",
            "ai:vision", "library:read", "notes:write", "reader:control", "sites:profile", "comics:source"
        )
        private val SAFE_PROFILE_ID = Regex("^[a-z0-9][a-z0-9._-]{1,62}$")
        private val SAFE_AUTH_KEY_RE = Regex("^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$")
        private val RESERVED_SITE_PROFILE_IDS = setOf("sphinx")
        private val VALID_BROWSER_MODES = setOf("static", "structure", "auto", "render")
        private val VALID_AUTH_FIELD_TYPES = setOf("text", "password", "textarea")
        private val VALID_COMIC_DIRECTIONS = setOf("rtl", "ltr")
    }

    // ---------- helpers ----------

    private fun isInsideDir(target: File, base: File): Boolean {
        val basePath = base.canonicalFile.toPath()
        val targetPath = target.canonicalFile.toPath()
        return targetPath != basePath && targetPath.startsWith(basePath)
    }

    private fun isSafeRelativeAsset(path: String): Boolean {
        val trimmed = path.trim()
        if (trimmed.isEmpty() || trimmed.startsWith("/") || trimmed.startsWith("\\")) return false
        if (Regex("^[a-zA-Z]:").containsMatchIn(trimmed)) return false
        val parts = trimmed.split(Regex("[/\\\\]+"))
        return parts.all { it.isNotEmpty() && it != "." && it != ".." }
    }

    private fun validateManifest(raw: JSONObject): JSONObject {
        val id = raw.optStr("id", "").trim()
        if (!Regex("^[a-z0-9][a-z0-9._-]{1,62}$").matches(id)) {
            throw IllegalArgumentException("插件 id 必须由 2-63 位小写字母、数字或 ._- 组成")
        }
        val name = raw.optStr("name", "").trim()
        if (name.isEmpty() || name.length > 80) {
            throw IllegalArgumentException("插件 name 不能为空且不超过 80 个字符")
        }
        val version = raw.optStr("version", "").trim()
        if (!Regex("^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$").matches(version)) {
            throw IllegalArgumentException("插件 version 必须符合语义化版本格式（如 1.0.0）")
        }
        val main = raw.optStr("main", "main.js").ifBlank { "main.js" }
            .replace('\\', '/').replace(Regex("^(?:\\./)+"), "")
        if (!isSafeRelativeAsset(main)) throw IllegalArgumentException("manifest.main 必须是安全的相对路径")
        val styles = raw.optStr("styles", "").trim()
            .replace('\\', '/').replace(Regex("^(?:\\./)+"), "")
        if (styles.isNotEmpty() && !isSafeRelativeAsset(styles)) {
            throw IllegalArgumentException("manifest.styles 必须是安全的相对路径")
        }
        val cover = raw.optStr("cover", "").trim()
            .replace('\\', '/').replace(Regex("^(?:\\./)+"), "")
        if (cover.isNotEmpty() && !isSafeRelativeAsset(cover)) {
            throw IllegalArgumentException("manifest.cover 必须是安全的相对路径")
        }
        val perms = JSONArray()
        val rawPerms = raw.optJSONArray("permissions") ?: JSONArray()
        val seen = mutableSetOf<String>()
        for (i in 0 until rawPerms.length()) {
            val perm = rawPerms.optString(i, "")
            if (perm !in ALLOWED_PERMISSIONS) {
                throw IllegalArgumentException("未知或不受支持的权限声明: $perm")
            }
            if (perm !in seen) {
                seen.add(perm)
                perms.put(perm)
            }
        }
        val siteProfiles = JSONArray()
        val rawSiteProfiles = raw.opt("siteProfiles")
        if (rawSiteProfiles != null && rawSiteProfiles !== JSONObject.NULL) {
            val arr = rawSiteProfiles as? JSONArray ?: throw IllegalArgumentException("manifest.siteProfiles 必须是相对路径数组")
            if (arr.length() > 16) throw IllegalArgumentException("manifest.siteProfiles 最多包含 16 个画像文件")
            val seenProfiles = mutableSetOf<String>()
            for (i in 0 until arr.length()) {
                val item = arr.opt(i) as? String
                    ?: throw IllegalArgumentException("manifest.siteProfiles 只能包含安全的相对 .json 文件路径")
                if (!isSafeRelativeAsset(item) || !item.trim().lowercase(Locale.ROOT).endsWith(".json")) {
                    throw IllegalArgumentException("manifest.siteProfiles 只能包含安全的相对 .json 文件路径")
                }
                val norm = item.trim().replace('\\', '/')
                if (seenProfiles.add(norm)) siteProfiles.put(norm)
            }
        }
        if (siteProfiles.length() > 0 && !seen.contains("sites:profile")) {
            throw IllegalArgumentException("声明 siteProfiles 时必须在 permissions 中包含 sites:profile")
        }
        val comicSources = JSONArray()
        val rawComicSources = raw.opt("comicSources")
        if (rawComicSources != null && rawComicSources !== JSONObject.NULL) {
            val arr = rawComicSources as? JSONArray ?: throw IllegalArgumentException("manifest.comicSources 必须是相对路径数组")
            if (arr.length() > 16) throw IllegalArgumentException("manifest.comicSources 最多包含 16 个图源文件")
            val seenSources = mutableSetOf<String>()
            for (i in 0 until arr.length()) {
                val item = arr.opt(i) as? String
                    ?: throw IllegalArgumentException("manifest.comicSources 只能包含安全的相对 .json 文件路径")
                if (!isSafeRelativeAsset(item) || !item.trim().lowercase(Locale.ROOT).endsWith(".json")) {
                    throw IllegalArgumentException("manifest.comicSources 只能包含安全的相对 .json 文件路径")
                }
                val norm = item.trim().replace('\\', '/')
                if (seenSources.add(norm)) comicSources.put(norm)
            }
        }
        if (comicSources.length() > 0 && !seen.contains("comics:source")) {
            throw IllegalArgumentException("声明 comicSources 时必须在 permissions 中包含 comics:source")
        }
        val homepage = raw.optStr("homepage", "").trim()
        return JSONObject().apply {
            put("id", id)
            put("name", name)
            put("version", version)
            put("description", raw.optStr("description", "").trim())
            put("author", raw.optStr("author", "").trim().ifBlank { "Community" })
            if (raw.optStr("minAppVersion", "").isNotBlank()) put("minAppVersion", raw.optStr("minAppVersion").trim())
            put("isDesktopOnly", raw.optBoolean("isDesktopOnly", false))
            put("main", main)
            if (styles.isNotEmpty()) put("styles", styles)
            if (cover.isNotEmpty()) put("cover", cover)
            if (siteProfiles.length() > 0) put("siteProfiles", siteProfiles)
            if (comicSources.length() > 0) put("comicSources", comicSources)
            val categories = raw.optJSONArray("categories")
            if (categories != null && categories.length() > 0) put("categories", categories)
            val platforms = raw.optJSONArray("platforms")
            if (platforms != null && platforms.length() > 0) put("platforms", platforms)
            put("permissions", perms)
            if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(homepage)) put("homepage", homepage)
        }
    }

    private fun cleanSiteSelector(raw: JSONObject, key: String, label: String, required: Boolean = false): String? {
        if (!raw.has(key)) {
            if (required) throw IllegalArgumentException("站点画像缺少必填选择器：$label")
            return null
        }
        val value = raw.opt(key) as? String ?: throw IllegalArgumentException("站点画像选择器格式无效：$label")
        val trimmed = value.trim()
        if (required && trimmed.isEmpty()) throw IllegalArgumentException("站点画像选择器不能为空：$label")
        if (trimmed.length > 512) throw IllegalArgumentException("站点画像选择器过长：$label")
        return trimmed.ifEmpty { null }
    }

    // Mirrors validateSiteProfile in src/shared/plugins.ts. Returns the normalized profile JSON.
    private fun validateSiteProfileJson(raw: JSONObject): JSONObject {
        val id = raw.optStr("id", "").trim()
        if (!SAFE_PROFILE_ID.matches(id)) {
            throw IllegalArgumentException("站点画像 id 必须由 2-63 位小写字母、数字或 ._- 组成")
        }
        if (id in RESERVED_SITE_PROFILE_IDS) throw IllegalArgumentException("第三方插件不能使用内置保留画像 id：$id")
        val marker = cleanSiteSelector(raw, "marker", "marker", required = true)!!
        val body = cleanSiteSelector(raw, "body", "body", required = true)!!
        val remove = cleanSiteSelector(raw, "remove", "remove")
        val tree = cleanSiteSelector(raw, "tree", "tree")
        val sidebar = cleanSiteSelector(raw, "sidebar", "sidebar")
        val next = cleanSiteSelector(raw, "next", "next")
        val title = cleanSiteSelector(raw, "title", "title")
        val callouts = cleanSiteSelector(raw, "callouts", "callouts")
        val name = raw.optStr("name", "").trim().take(80)
        val adapterRaw = raw.opt("adapter") as? String
        if (adapterRaw == null || !isSafeRelativeAsset(adapterRaw) || !adapterRaw.trim().lowercase(Locale.ROOT).endsWith(".js")) {
            throw IllegalArgumentException("站点画像必须声明安全的相对 .js 适配器路径（adapter）")
        }
        val adapter = adapterRaw.trim().replace('\\', '/')

        var browser: JSONObject? = null
        if (raw.has("browser")) {
            val b = raw.opt("browser") as? JSONObject ?: throw IllegalArgumentException("站点画像 browser 必须是对象")
            val mode = b.optStr("mode", "").trim()
            if (mode !in VALID_BROWSER_MODES) throw IllegalArgumentException("不支持的 browser.mode：$mode")
            val readySelector = cleanSiteSelector(b, "readySelector", "browser.readySelector")
            val expandSelector = cleanSiteSelector(b, "expandSelector", "browser.expandSelector")
            val rawSettle = if (b.has("settleMs") && !b.isNull("settleMs")) b.optDouble("settleMs", Double.NaN) else null
            val settleMs = if (rawSettle != null && rawSettle.isFinite()) {
                Math.round(rawSettle).coerceIn(0L, 5000L).toInt()
            } else null
            browser = JSONObject().apply {
                put("mode", mode)
                if (readySelector != null) put("readySelector", readySelector)
                if (expandSelector != null) put("expandSelector", expandSelector)
                if (settleMs != null) put("settleMs", settleMs)
            }
        }

        return JSONObject().apply {
            put("id", id)
            if (name.isNotEmpty()) put("name", name)
            put("marker", marker)
            put("body", body)
            if (remove != null) put("remove", remove)
            if (callouts != null) put("callouts", callouts)
            if (tree != null) put("tree", tree)
            if (sidebar != null) put("sidebar", sidebar)
            if (next != null) put("next", next)
            if (title != null) put("title", title)
            if (browser != null) put("browser", browser)
            put("adapter", adapter)
        }
    }

    // Validates every declared profile and its adapter, returning normalized profile bytes plus adapter bytes.
    private fun validateProfileAssets(siteProfiles: JSONArray?, files: Map<String, ByteArray>): List<Pair<String, ByteArray>> {
        val result = mutableListOf<Pair<String, ByteArray>>()
        if (siteProfiles == null) return result
        for (i in 0 until siteProfiles.length()) {
            val rel = siteProfiles.getString(i)
            val buf = files[rel] ?: throw IllegalArgumentException("插件缺少文档站画像文件 $rel")
            if (buf.size > MAX_PLUGIN_ASSET_BYTES) throw IllegalArgumentException("文档站画像文件 $rel 超过 512KB 限制")
            val parsed = try {
                JSONObject(String(buf, Charsets.UTF_8).removePrefix("\uFEFF"))
            } catch (_: Exception) {
                throw IllegalArgumentException("文档站画像 $rel 不是合法 JSON")
            }
            val normalized = try {
                validateSiteProfileJson(parsed)
            } catch (e: IllegalArgumentException) {
                throw IllegalArgumentException("文档站画像 $rel 校验失败：${e.message}")
            }
            if (result.none { it.first == rel }) {
                result.add(rel to normalized.toString(2).toByteArray(Charsets.UTF_8))
            }
            val adapter = normalized.getString("adapter")
            val adapterBuf = files[adapter] ?: throw IllegalArgumentException("插件缺少文档站适配器脚本 $adapter")
            if (adapterBuf.size > MAX_PLUGIN_ASSET_BYTES) throw IllegalArgumentException("文档站适配器脚本 $adapter 超过 512KB 限制")
            if (result.none { it.first == adapter }) result.add(adapter to adapterBuf)
        }
        return result
    }

    // Mirrors validateComicSourceProfile in src/shared/plugins.ts. Returns the normalized comic source JSON.
    private fun validateComicSourceProfileJson(raw: JSONObject): JSONObject {
        val id = raw.optStr("id", "").trim()
        if (!SAFE_PROFILE_ID.matches(id)) {
            throw IllegalArgumentException("漫画图源 id 必须由 2-63 位小写字母、数字或 ._- 组成")
        }
        if (raw.has("name") && !raw.isNull("name") && raw.opt("name") !is String) {
            throw IllegalArgumentException("漫画图源 name 必须是字符串")
        }
        val name = raw.optStr("name", "").trim().take(80)

        val rawPatterns = raw.opt("urlPatterns") as? JSONArray
            ?: throw IllegalArgumentException("漫画图源 urlPatterns 必须是非空字符串数组")
        if (rawPatterns.length() == 0) {
            throw IllegalArgumentException("漫画图源 urlPatterns 必须是非空字符串数组")
        }
        if (rawPatterns.length() > 16) {
            throw IllegalArgumentException("漫画图源 urlPatterns 最多包含 16 条规则")
        }
        val urlPatterns = JSONArray()
        val seenPatterns = mutableSetOf<String>()
        for (i in 0 until rawPatterns.length()) {
            val item = rawPatterns.opt(i) as? String
                ?: throw IllegalArgumentException("漫画图源 urlPatterns 每一项必须是字符串")
            val trimmed = item.trim()
            if (trimmed.isEmpty() || trimmed.length > 512) {
                throw IllegalArgumentException("漫画图源 urlPatterns 规则不能为空且不超过 512 个字符")
            }
            try {
                Regex(trimmed)
            } catch (_: Exception) {
                throw IllegalArgumentException("漫画图源 urlPatterns 包含无效正则表达式：$trimmed")
            }
            if (seenPatterns.add(trimmed)) urlPatterns.put(trimmed)
        }

        val adapterRaw = raw.opt("adapter") as? String
        if (adapterRaw == null || !isSafeRelativeAsset(adapterRaw) || !adapterRaw.trim().lowercase(Locale.ROOT).endsWith(".js")) {
            throw IllegalArgumentException("漫画图源必须声明安全的相对 .js 适配器路径（adapter）")
        }
        val adapter = adapterRaw.trim().replace('\\', '/')

        var defaultDirection: String? = null
        if (raw.has("defaultDirection") && !raw.isNull("defaultDirection")) {
            val dir = raw.opt("defaultDirection") as? String
            if (dir == null || dir !in VALID_COMIC_DIRECTIONS) {
                throw IllegalArgumentException("不支持的 defaultDirection：${raw.opt("defaultDirection")}")
            }
            defaultDirection = dir
        }

        var rateLimitMs: Int? = null
        if (raw.has("rateLimitMs") && !raw.isNull("rateLimitMs")) {
            val num = (raw.opt("rateLimitMs") as? Number)?.toDouble()
            if (num == null || !num.isFinite() || num < 0.0) {
                throw IllegalArgumentException("漫画图源 rateLimitMs 必须是非负有限数字")
            }
            rateLimitMs = Math.round(num).coerceIn(0L, 60_000L).toInt()
        }

        var authFields: JSONArray? = null
        if (raw.has("authFields") && !raw.isNull("authFields")) {
            val arr = raw.opt("authFields") as? JSONArray
                ?: throw IllegalArgumentException("漫画图源 authFields 必须是数组")
            if (arr.length() > 16) throw IllegalArgumentException("漫画图源 authFields 最多包含 16 个字段")
            val seenKeys = mutableSetOf<String>()
            val cleaned = JSONArray()
            for (i in 0 until arr.length()) {
                val f = arr.opt(i) as? JSONObject
                    ?: throw IllegalArgumentException("漫画图源 authFields 每项必须是对象")
                val key = f.optStr("key", "").trim()
                if (!SAFE_AUTH_KEY_RE.matches(key)) {
                    throw IllegalArgumentException("漫画图源 authFields.key 无效：${f.opt("key")}")
                }
                if (!seenKeys.add(key)) {
                    throw IllegalArgumentException("漫画图源 authFields.key 重复：$key")
                }
                val label = f.optStr("label", "").trim()
                if (label.isEmpty() || label.length > 80) {
                    throw IllegalArgumentException("漫画图源 authFields.label 不能为空且不超过 80 个字符：$key")
                }
                var fieldType: String? = null
                if (f.has("type") && !f.isNull("type")) {
                    val rawType = (f.opt("type") as? String)?.trim().orEmpty()
                    if (rawType !in VALID_AUTH_FIELD_TYPES) {
                        throw IllegalArgumentException("不支持的 authFields.type：${f.opt("type")}")
                    }
                    fieldType = rawType
                }
                val secret = if (f.has("secret") && f.opt("secret") is Boolean) f.getBoolean("secret") else null
                var placeholder: String? = null
                if (f.has("placeholder") && !f.isNull("placeholder")) {
                    val pStr = f.opt("placeholder") as? String
                        ?: throw IllegalArgumentException("authFields.placeholder 必须是字符串：$key")
                    val pTrimmed = pStr.trim().take(160)
                    if (pTrimmed.isNotEmpty()) placeholder = pTrimmed
                }
                val required = if (f.has("required") && f.opt("required") is Boolean) f.getBoolean("required") else null
                cleaned.put(JSONObject().apply {
                    put("key", key)
                    put("label", label)
                    if (fieldType != null) put("type", fieldType)
                    if (secret != null) put("secret", secret)
                    if (placeholder != null) put("placeholder", placeholder)
                    if (required != null) put("required", required)
                })
            }
            authFields = cleaned
        }

        var headers: JSONObject? = null
        if (raw.has("headers") && !raw.isNull("headers")) {
            val obj = raw.opt("headers") as? JSONObject
                ?: throw IllegalArgumentException("漫画图源 headers 必须是键值对象")
            val cleaned = JSONObject()
            var count = 0
            val keys = obj.keys()
            while (keys.hasNext()) {
                val rawKey = keys.next()
                count++
                if (count > 16) throw IllegalArgumentException("漫画图源 headers 最多包含 16 项")
                val k = rawKey.trim()
                val v = obj.opt(rawKey) as? String
                if (k.isEmpty() || Regex("[\\r\\n:]").containsMatchIn(k) || v == null || Regex("[\\r\\n]").containsMatchIn(v)) {
                    throw IllegalArgumentException("漫画图源 headers 包含无效请求头：$rawKey")
                }
                cleaned.put(k, v.trim())
            }
            headers = cleaned
        }

        return JSONObject().apply {
            put("id", id)
            if (name.isNotEmpty()) put("name", name)
            put("urlPatterns", urlPatterns)
            put("adapter", adapter)
            if (authFields != null) put("authFields", authFields)
            if (defaultDirection != null) put("defaultDirection", defaultDirection)
            if (rateLimitMs != null) put("rateLimitMs", rateLimitMs)
            if (headers != null) put("headers", headers)
        }
    }

    private fun validateComicSourceAssets(comicSources: JSONArray?, files: Map<String, ByteArray>): List<Pair<String, ByteArray>> {
        val result = mutableListOf<Pair<String, ByteArray>>()
        if (comicSources == null) return result
        for (i in 0 until comicSources.length()) {
            val rel = comicSources.getString(i)
            val buf = files[rel] ?: throw IllegalArgumentException("插件缺少漫画图源文件 $rel")
            if (buf.size > MAX_PLUGIN_ASSET_BYTES) throw IllegalArgumentException("漫画图源文件 $rel 超过 512KB 限制")
            val parsed = try {
                JSONObject(String(buf, Charsets.UTF_8).removePrefix("\uFEFF"))
            } catch (_: Exception) {
                throw IllegalArgumentException("漫画图源 $rel 不是合法 JSON")
            }
            val normalized = try {
                validateComicSourceProfileJson(parsed)
            } catch (e: IllegalArgumentException) {
                throw IllegalArgumentException("漫画图源 $rel 校验失败：${e.message}")
            }
            if (result.none { it.first == rel }) {
                result.add(rel to normalized.toString(2).toByteArray(Charsets.UTF_8))
            }
            val adapter = normalized.getString("adapter")
            val adapterBuf = files[adapter] ?: throw IllegalArgumentException("插件缺少漫画图源适配器脚本 $adapter")
            if (adapterBuf.size > MAX_PLUGIN_ASSET_BYTES) throw IllegalArgumentException("漫画图源适配器脚本 $adapter 超过 512KB 限制")
            if (result.none { it.first == adapter }) result.add(adapter to adapterBuf)
        }
        return result
    }

    private fun compareSemver(a: String, b: String): Int {
        fun parse(raw: String): Pair<List<Int>, String?> {
            val cleaned = raw.trim().removePrefix("v").removePrefix("V")
            val corePart = cleaned.split('-', limit = 2)
            val core = corePart[0].split('.').map { it.toIntOrNull() ?: 0 }.toMutableList()
            while (core.size < 3) core.add(0)
            val pre = if (corePart.size > 1 && corePart[1].isNotEmpty()) corePart[1] else null
            return core to pre
        }
        val (ca, pa) = parse(a)
        val (cb, pb) = parse(b)
        for (i in 0 until 3) {
            if (ca[i] != cb[i]) return if (ca[i] > cb[i]) 1 else -1
        }
        if (pa == null && pb == null) return 0
        if (pa == null) return 1
        if (pb == null) return -1
        if (pa == pb) return 0
        return if (pa > pb) 1 else -1
    }

    private fun normalizeGithubRepoInput(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        var text = raw.trim()
        text = text.replace(Regex("^https?://(www\\.)?github\\.com/", RegexOption.IGNORE_CASE), "")
        text = text.replace(Regex("\\.git$", RegexOption.IGNORE_CASE), "").replace(Regex("/+$"), "")
        val parts = text.split('/').filter { it.isNotEmpty() }
        if (parts.size < 2) return null
        val owner = parts[0]
        val repo = parts[1]
        val valid = Regex("^[A-Za-z0-9_.-]+$")
        if (!valid.matches(owner) || !valid.matches(repo)) return null
        return "$owner/$repo"
    }

    private fun extractGithubRepoFromUrl(rawUrl: String?): String? {
        if (rawUrl.isNullOrBlank()) return null
        val trimmed = rawUrl.trim()
        if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) return null
        return try {
            val url = URL(trimmed)
            val host = url.host.lowercase()
            if (host != "github.com" && host != "www.github.com") return null
            val segments = url.path.split('/').filter { it.isNotEmpty() }
            if (segments.size < 2) return null
            if (segments.getOrNull(2) == "tree" || segments.getOrNull(2) == "blob") return null
            val repo = segments[1].replace(Regex("\\.git$", RegexOption.IGNORE_CASE), "")
            val valid = Regex("^[A-Za-z0-9_.-]+$")
            if (!valid.matches(segments[0]) || !valid.matches(repo)) return null
            "${segments[0]}/$repo"
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveHomepageUrl(homepage: String?, repo: String?): String? {
        val h = homepage?.trim().orEmpty()
        if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(h)) return h
        val r = repo?.trim().orEmpty()
        if (Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$").matches(r)) return "https://github.com/$r"
        return null
    }

    private fun readMetaMap(): JSONObject {
        if (!registryFile.exists()) return JSONObject()
        return try {
            JSONObject(registryFile.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun writeMetaMap(meta: JSONObject) {
        registryFile.writeText(meta.toString(2), Charsets.UTF_8)
    }

    private fun httpGet(url: String, timeoutMs: Int = 8000, headers: Map<String, String> = emptyMap()): Pair<Int, ByteArray> {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                for ((k, v) in headers) setRequestProperty(k, v)
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val bytes = stream?.use { it.readBytes() } ?: ByteArray(0)
            code to bytes
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    private fun manifestPermissionsList(manifest: JSONObject): List<String> {
        val arr = manifest.optJSONArray("permissions") ?: return emptyList()
        val out = mutableListOf<String>()
        for (i in 0 until arr.length()) out.add(arr.optString(i, ""))
        return out
    }

    // ---------- registry / install ----------

    fun listInstalled(): JSONArray {
        val metaMap = readMetaMap()
        val records = JSONArray()
        val dirs = pluginsDir.listFiles()?.filter {
            it.isDirectory && it.name != "configs" && !it.name.startsWith(".")
        } ?: emptyList()
        for (dir in dirs) {
            val manifestFile = File(dir, "manifest.json")
            if (!manifestFile.exists()) continue
            try {
                val validated = validateManifest(JSONObject(manifestFile.readText(Charsets.UTF_8)))
                val meta = metaMap.optJSONObject(validated.optStr("id"))
                val repo = meta?.optStr("repo", "")?.ifBlank { null }
                val manifestHomepage = validated.optStr("homepage", "")
                val metaHomepage = meta?.optStr("homepage", "") ?: ""
                records.put(JSONObject().apply {
                    put("manifest", validated)
                    put("enabled", meta?.optBoolean("enabled", true) ?: true)
                    put("installSource", meta?.optStr("installSource", "local") ?: "local")
                    put("installedAt", meta?.optLong("installedAt", System.currentTimeMillis()) ?: System.currentTimeMillis())
                    put("updatedAt", meta?.optLong("updatedAt", System.currentTimeMillis()) ?: System.currentTimeMillis())
                    put("dirName", dir.name)
                    if (repo != null) put("repo", repo)
                    val resolved = resolveHomepageUrl(manifestHomepage.ifBlank { metaHomepage }, repo)
                    if (resolved != null) put("homepage", resolved)
                    val metaCoverUrl = meta?.optStr("coverUrl", "") ?: ""
                    if (metaCoverUrl.isNotBlank()) put("coverUrl", metaCoverUrl)
                })
            } catch (_: Exception) {
                // ignore broken plugin folder
            }
        }
        // sort by updatedAt desc
        val list = (0 until records.length()).map { records.getJSONObject(it) }
            .sortedByDescending { it.optLong("updatedAt", 0L) }
        return JSONArray().apply { list.forEach { put(it) } }
    }

    fun readBundle(pluginId: String): JSONObject? {
        val arr = listInstalled()
        var rec: JSONObject? = null
        for (i in 0 until arr.length()) {
            val item = arr.getJSONObject(i)
            if (item.getJSONObject("manifest").optStr("id") == pluginId) {
                rec = item
                break
            }
        }
        if (rec == null) return null
        val manifest = rec.getJSONObject("manifest")
        val pluginRoot = File(pluginsDir, rec.optStr("dirName"))
        val mainFile = File(pluginRoot, manifest.optStr("main", "main.js")).canonicalFile
        if (!isInsideDir(mainFile, pluginRoot) || !mainFile.exists()) return null
        val mainCode = mainFile.readText(Charsets.UTF_8)
        var stylesCss = ""
        val stylesRel = manifest.optStr("styles", "")
        if (stylesRel.isNotEmpty()) {
            val stylesFile = File(pluginRoot, stylesRel).canonicalFile
            if (isInsideDir(stylesFile, pluginRoot) && stylesFile.exists()) {
                stylesCss = stylesFile.readText(Charsets.UTF_8)
            }
        }
        return JSONObject().apply {
            put("manifest", manifest)
            put("mainCode", mainCode)
            put("stylesCss", stylesCss)
        }
    }

    fun listEnabledSiteProfiles(): JSONArray {
        val out = JSONArray()
        if (settingsStore.getPublicSettings().optBoolean("pluginSafeMode", false)) return out
        val seenIds = HashSet<String>()
        val installed = listInstalled()
        for (i in 0 until installed.length()) {
            val rec = installed.getJSONObject(i)
            val manifest = rec.getJSONObject("manifest")
            val profiles = manifest.optJSONArray("siteProfiles") ?: continue
            if (!rec.optBoolean("enabled", true) || profiles.length() == 0 ||
                !manifestPermissionsList(manifest).contains("sites:profile")) continue
            val pluginRoot = File(pluginsDir, rec.optStr("dirName"))
            for (j in 0 until profiles.length()) {
                try {
                    val file = File(pluginRoot, profiles.getString(j)).canonicalFile
                    if (!isInsideDir(file, pluginRoot) || !file.isFile || file.length() > MAX_PLUGIN_ASSET_BYTES) continue
                    val prof = validateSiteProfileJson(JSONObject(file.readText(Charsets.UTF_8).removePrefix("\uFEFF")))
                    val id = prof.getString("id")
                    if (id in seenIds) continue
                    val adapterFile = File(pluginRoot, prof.getString("adapter")).canonicalFile
                    if (!isInsideDir(adapterFile, pluginRoot) || !adapterFile.isFile || adapterFile.length() > MAX_PLUGIN_ASSET_BYTES) continue
                    prof.put("adapterCode", adapterFile.readText(Charsets.UTF_8))
                    prof.put("pluginId", manifest.optStr("id"))
                    seenIds.add(id)
                    out.put(prof)
                } catch (_: Exception) {
                    // Broken profile files are skipped, matching the desktop listEnabledSiteProfiles.
                }
            }
        }
        return out
    }

    /**
     * Lists enabled plugin comic source profiles with loaded adapter JS code,
     * mirroring `PluginManager.listEnabledComicSources()` on Desktop.
     */
    fun listEnabledComicSources(): JSONArray {
        val out = JSONArray()
        if (settingsStore.getPublicSettings().optBoolean("pluginSafeMode", false)) return out
        val seenIds = HashSet<String>()
        val installed = listInstalled()
        for (i in 0 until installed.length()) {
            val rec = installed.getJSONObject(i)
            val manifest = rec.getJSONObject("manifest")
            val sources = manifest.optJSONArray("comicSources") ?: continue
            if (!rec.optBoolean("enabled", true) || sources.length() == 0 ||
                !manifestPermissionsList(manifest).contains("comics:source")
            ) continue
            val pluginId = manifest.optStr("id")
            val pluginRoot = File(pluginsDir, rec.optStr("dirName"))
            for (j in 0 until sources.length()) {
                try {
                    val file = File(pluginRoot, sources.getString(j)).canonicalFile
                    if (!isInsideDir(file, pluginRoot) || !file.isFile || file.length() > MAX_PLUGIN_ASSET_BYTES) continue
                    val prof = validateComicSourceProfileJson(JSONObject(file.readText(Charsets.UTF_8).removePrefix("\uFEFF")))
                    val id = prof.getString("id")
                    if (id in seenIds) continue
                    val adapterFile = File(pluginRoot, prof.getString("adapter")).canonicalFile
                    if (!isInsideDir(adapterFile, pluginRoot) || !adapterFile.isFile || adapterFile.length() > MAX_PLUGIN_ASSET_BYTES) continue
                    prof.put("adapterCode", adapterFile.readText(Charsets.UTF_8))
                    seenIds.add(id)
                    out.put(JSONObject().apply {
                        put("pluginId", pluginId)
                        put("enabled", true)
                        put("profile", prof)
                    })
                } catch (_: Exception) {
                    // Broken comic source files are skipped, matching desktop listEnabledComicSources.
                }
            }
        }
        return out
    }

    private fun writePluginFiles(manifest: JSONObject, files: Map<String, ByteArray>, installSource: String, repo: String?, homepage: String?, coverUrl: String? = null): JSONObject {
        if (manifest.optBoolean("isDesktopOnly", false)) {
            throw IllegalArgumentException("该插件仅支持桌面端（isDesktopOnly: true），暂不支持在手机端安装")
        }
        val profileAssets = validateProfileAssets(manifest.optJSONArray("siteProfiles"), files)
        val comicSourceAssets = validateComicSourceAssets(manifest.optJSONArray("comicSources"), files)
        val id = manifest.getString("id")
        val targetDir = File(pluginsDir, id)
        if (!isInsideDir(targetDir, pluginsDir)) throw IllegalArgumentException("非法的插件安装目录")
        targetDir.mkdirs()
        File(targetDir, "manifest.json").writeText(manifest.toString(2), Charsets.UTF_8)

        val mainRel = manifest.optStr("main", "main.js").replace('\\', '/')
        val mainBytes = files[mainRel] ?: throw IllegalArgumentException("插件缺少入口文件 $mainRel")
        val destMain = File(targetDir, mainRel).canonicalFile
        if (!isInsideDir(destMain, targetDir)) throw IllegalArgumentException("非法的入口文件路径 $mainRel")
        destMain.parentFile?.mkdirs()
        destMain.writeBytes(mainBytes)

        val stylesRel = manifest.optStr("styles", "").replace('\\', '/')
        if (stylesRel.isNotEmpty()) {
            val stylesBytes = files[stylesRel]
            if (stylesBytes != null) {
                val destStyles = File(targetDir, stylesRel).canonicalFile
                if (!isInsideDir(destStyles, targetDir)) throw IllegalArgumentException("非法的样式文件路径 $stylesRel")
                destStyles.parentFile?.mkdirs()
                destStyles.writeBytes(stylesBytes)
            }
        }

        val coverRel = manifest.optStr("cover", "").replace('\\', '/')
        if (coverRel.isNotEmpty()) {
            val coverBytes = files[coverRel]
            if (coverBytes != null) {
                val destCover = File(targetDir, coverRel).canonicalFile
                if (!isInsideDir(destCover, targetDir)) throw IllegalArgumentException("非法的封面文件路径 $coverRel")
                destCover.parentFile?.mkdirs()
                destCover.writeBytes(coverBytes)
            }
        }

        for ((rel, bytes) in profileAssets) {
            val dest = File(targetDir, rel).canonicalFile
            if (!isInsideDir(dest, targetDir)) throw IllegalArgumentException("非法的文档站画像路径 $rel")
            dest.parentFile?.mkdirs()
            dest.writeBytes(bytes)
        }

        for ((rel, bytes) in comicSourceAssets) {
            val dest = File(targetDir, rel).canonicalFile
            if (!isInsideDir(dest, targetDir)) throw IllegalArgumentException("非法的漫画图源路径 $rel")
            dest.parentFile?.mkdirs()
            dest.writeBytes(bytes)
        }

        val metaMap = readMetaMap()
        val now = System.currentTimeMillis()
        val prev = metaMap.optJSONObject(id)
        val entry = JSONObject().apply {
            put("enabled", prev?.optBoolean("enabled", true) ?: true)
            put("installSource", installSource)
            put("installedAt", prev?.optLong("installedAt", now) ?: now)
            put("updatedAt", now)
            put("dirName", id)
            val finalRepo = repo ?: prev?.optStr("repo", "")?.ifBlank { null }
            val finalHomepage = homepage ?: prev?.optStr("homepage", "")?.ifBlank { null }
            if (finalRepo != null) put("repo", finalRepo)
            if (finalHomepage != null) put("homepage", finalHomepage)
            val finalCoverUrl = coverUrl ?: prev?.optStr("coverUrl", "")?.ifBlank { null }
            if (finalCoverUrl != null) put("coverUrl", finalCoverUrl)
        }
        metaMap.put(id, entry)
        writeMetaMap(metaMap)

        val arr = listInstalled()
        for (i in 0 until arr.length()) {
            val rec = arr.getJSONObject(i)
            if (rec.getJSONObject("manifest").optStr("id") == id) return rec
        }
        throw IllegalStateException("插件安装后未能读取 manifest")
    }

    fun installFromZipBytes(zipBytes: ByteArray, installSource: String, repo: String?, homepage: String?, coverUrl: String? = null): JSONObject {
        if (zipBytes.size > MAX_PLUGIN_ZIP_BYTES) throw IllegalArgumentException("插件压缩包超过 2MB 安全限制")
        val rawEntries = mutableMapOf<String, ByteArray>()
        var totalUncompressed = 0
        ZipInputStream(zipBytes.inputStream()).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                val normalized = entry.name.replace('\\', '/')
                if (!entry.isDirectory && normalized.isNotEmpty()) {
                    val skip = normalized.startsWith("__MACOSX/") ||
                        normalized.endsWith("/.DS_Store") || normalized == ".DS_Store" ||
                        normalized.endsWith("/Thumbs.db") || normalized == "Thumbs.db"
                    if (!skip) {
                        if (normalized.startsWith("/") || Regex("^[a-zA-Z]:").containsMatchIn(normalized)) {
                            throw IllegalArgumentException("压缩包包含非法绝对路径: $normalized")
                        }
                        val parts = normalized.split('/')
                        if (parts.any { it.isEmpty() || it == "." || it == ".." }) {
                            throw IllegalArgumentException("压缩包包含不安全的相对路径: $normalized")
                        }
                        val out = ByteArrayOutputStream()
                        val buf = ByteArray(8192)
                        var read: Int
                        while (zis.read(buf).also { read = it } != -1) {
                            out.write(buf, 0, read)
                            if (out.size() > MAX_PLUGIN_ASSET_BYTES) {
                                throw IllegalArgumentException("插件文件 $normalized 超过 512KB 限制")
                            }
                        }
                        totalUncompressed += out.size()
                        if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
                            throw IllegalArgumentException("插件解压后总大小超过 2MB 安全限制")
                        }
                        rawEntries[normalized] = out.toByteArray()
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
        if (rawEntries.isEmpty()) throw IllegalArgumentException("ZIP 压缩包中未包含任何有效文件")

        // Strip single wrapping root folder if manifest.json sits one level deep
        var entries = rawEntries
        if (!entries.containsKey("manifest.json")) {
            val firstSegments = entries.keys.map { it.split('/')[0] }
            val commonRoot = firstSegments.firstOrNull()
            if (commonRoot != null && entries.keys.all { it.contains('/') && it.startsWith("$commonRoot/") }) {
                val stripped = mutableMapOf<String, ByteArray>()
                for ((k, v) in entries) stripped[k.substring(commonRoot.length + 1)] = v
                entries = stripped
            }
        }

        val manifestBytes = entries["manifest.json"] ?: throw IllegalArgumentException("插件压缩包缺少 manifest.json")
        val manifest = validateManifest(JSONObject(String(manifestBytes, Charsets.UTF_8).removePrefix("﻿")))
        return writePluginFiles(manifest, entries, installSource, repo, homepage, coverUrl)
    }

    fun installFromAssetsExample(exampleId: String, repo: String?, homepage: String?): JSONObject {
        val safeId = exampleId.replace(Regex("[^a-zA-Z0-9._-]"), "")
        val assetRoot = "examples/$safeId"
        val files = mutableMapOf<String, ByteArray>()
        val names = try {
            context.assets.list(assetRoot)?.toList() ?: emptyList()
        } catch (_: Exception) {
            emptyList()
        }
        if (names.isEmpty()) throw IllegalArgumentException("未找到内置示例插件资源 $exampleId")
        for (name in names) {
            try {
                context.assets.open("$assetRoot/$name").use { files[name] = it.readBytes() }
            } catch (_: Exception) {
                // skip unreadable asset entries
            }
        }
        val manifestBytes = files["manifest.json"] ?: throw IllegalArgumentException("内置示例插件缺少 manifest.json")
        val manifest = validateManifest(JSONObject(String(manifestBytes, Charsets.UTF_8)))
        return writePluginFiles(manifest, files, "builtin", repo, homepage)
    }

    private fun builtinFallbackEntries(): JSONArray {
        return JSONArray().apply {
            put(JSONObject().apply {
                put("id", "moonbeam-reading-companion")
                put("name", "月光伴读增强示例")
                put("version", "1.0.0")
                put("description", "官方示例插件：展示划词浮窗词汇卡片、:::tip 自定义语法预处理、:::flashcard 代码块渲染、右栏阅读统计面板与 JSON/Anki 笔记导出扩展。")
                put("author", "MoonBeam Team")
                put("repo", "yelle233/MoonBeam")
                put("minAppVersion", "1.0.5")
                put("isDesktopOnly", false)
                put("permissions", JSONArray().apply {
                    for (perm in listOf("ui:popover", "ui:panel", "ui:styles", "ui:commands", "markdown:transform", "notes:export", "ai:chat")) put(perm)
                })
                put("cover", "cover.webp")
                put("categories", JSONArray().apply {
                    put("functionality"); put("productivity")
                })
                put("platforms", JSONArray().apply {
                    put("windows"); put("macos"); put("linux"); put("android")
                })
                put("coverUrl", "https://raw.githubusercontent.com/yelle233/MoonBeam/main/examples/reading-companion-plugin/cover.webp")
                put("homepage", "https://github.com/yelle233/MoonBeam/tree/main/examples/reading-companion-plugin")
                put("bundledExampleId", "reading-companion-plugin")
                put("tags", JSONArray().apply {
                    put("官方示例"); put("SDK v1"); put("全扩展点")
                })
            })
        }
    }

    private fun isPublicPluginAssetHost(url: String): Boolean {
        return try {
            val u = URL(url)
            u.protocol.equals("https", ignoreCase = true) &&
                (u.host.equals("raw.githubusercontent.com", ignoreCase = true) ||
                    u.host.equals("cdn.jsdelivr.net", ignoreCase = true))
        } catch (_: Exception) {
            false
        }
    }

    private fun manifestCoverUrl(cover: String, manifestUrl: String): String? {
        if (cover.isBlank()) return null
        val relative = cover.split('/').joinToString("/") { android.net.Uri.encode(it) }
        return try {
            val resolved = URL(URL(manifestUrl), relative).toString()
            if (isPublicPluginAssetHost(resolved)) resolved else null
        } catch (_: Exception) {
            null
        }
    }

    // Mirrors desktop pluginManager.ts enrichMarketplaceEntries: best-effort fill of
    // missing categories/platforms/coverUrl from each entry's public manifestUrl.
    private fun enrichMarketplaceEntries(rawList: JSONArray): JSONArray {
        data class PendingEnrichment(val index: Int, val entry: JSONObject, val manifestUrl: String)

        val out = arrayOfNulls<Any>(rawList.length())
        val pending = mutableListOf<PendingEnrichment>()
        for (i in 0 until rawList.length()) {
            val entry = try { rawList.getJSONObject(i) } catch (_: Exception) { null }
            if (entry == null) {
                out[i] = rawList.opt(i)
                continue
            }
            val hasCategories = entry.optJSONArray("categories") != null
            val hasPlatforms = entry.optJSONArray("platforms") != null
            val hasCover = entry.optStr("coverUrl").isNotBlank()
            val manifestUrl = entry.optStr("manifestUrl")
            val bundledId = entry.optStr("bundledExampleId")
            val enriched = entry
            if (bundledId.isNotBlank() && (!hasCategories || !hasPlatforms)) {
                try {
                    val safeId = bundledId.replace(Regex("[^a-zA-Z0-9._-]"), "")
                    context.assets.open("examples/$safeId/manifest.json").use { stream ->
                        val manifest = JSONObject(String(stream.readBytes(), Charsets.UTF_8).removePrefix("﻿"))
                        if (!hasCategories) {
                            manifest.optJSONArray("categories")?.let { enriched.put("categories", it) }
                        }
                        if (!hasPlatforms) {
                            manifest.optJSONArray("platforms")?.let { enriched.put("platforms", it) }
                        }
                    }
                } catch (_: Exception) {}
            }
            val needsNetwork = bundledId.isBlank() &&
                (((!hasCategories && enriched.optJSONArray("categories") == null) ||
                    (!hasPlatforms && enriched.optJSONArray("platforms") == null) ||
                    !hasCover) && isPublicPluginAssetHost(manifestUrl))
            if (needsNetwork) pending.add(PendingEnrichment(i, enriched, manifestUrl)) else out[i] = enriched
        }

        if (pending.isNotEmpty()) {
            val pool = Executors.newFixedThreadPool(minOf(6, pending.size))
            try {
                val futures = pending.map { item ->
                    pool.submit<Pair<Int, JSONObject>> {
                        try {
                            val (code, bytes) = httpGet(item.manifestUrl, 3000)
                            if (code in 200..299) {
                                val manifest = JSONObject(String(bytes, Charsets.UTF_8).removePrefix("﻿"))
                                if (manifest.optStr("id") == item.entry.optStr("id")) {
                                    if (item.entry.optJSONArray("categories") == null) {
                                        manifest.optJSONArray("categories")?.let { item.entry.put("categories", it) }
                                    }
                                    if (item.entry.optJSONArray("platforms") == null) {
                                        manifest.optJSONArray("platforms")?.let { item.entry.put("platforms", it) }
                                    }
                                    if (item.entry.optStr("coverUrl").isBlank()) {
                                        val coverUrl = manifestCoverUrl(manifest.optStr("cover"), item.manifestUrl)
                                        if (!coverUrl.isNullOrBlank()) item.entry.put("coverUrl", coverUrl)
                                    }
                                }
                            }
                        } catch (_: Exception) {
                            // entry stays available even when optional metadata cannot be loaded
                        }
                        item.index to item.entry
                    }
                }
                for (future in futures) {
                    val (index, entry) = future.get()
                    out[index] = entry
                }
            } finally {
                pool.shutdown()
                try {
                    pool.awaitTermination(2, TimeUnit.SECONDS)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
            }
        }

        val result = JSONArray()
        for (item in out) result.put(item ?: JSONObject.NULL)
        return result
    }

    private fun cacheMarketEntries(list: JSONArray) {
        lastMarketEntries.clear()
        for (i in 0 until list.length()) {
            val entry = list.optJSONObject(i) ?: continue
            val id = entry.optStr("id")
            if (id.isNotBlank()) lastMarketEntries[id] = entry
        }
    }

    fun fetchMarketplaceIndex(): JSONObject {
        val registryUrl = settingsStore.getPublicSettings().optStr("pluginRegistryUrl", DEFAULT_REGISTRY_URL)
        if (registryUrl.isBlank() || !Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(registryUrl)) {
            return JSONObject().apply {
                put("entries", builtinFallbackEntries())
                put("fromFallback", true)
            }
        }
        val candidates = if (registryUrl == DEFAULT_REGISTRY_URL) listOf(registryUrl, CDN_REGISTRY_URL) else listOf(registryUrl)
        var lastError = ""
        for (url in candidates) {
            try {
                val (code, bytes) = httpGet(url, 8000)
                if (code !in 200..299) {
                    lastError = "远程插件索引返回 ($code)"
                    continue
                }
                val text = String(bytes, Charsets.UTF_8)
                val parsed = try { JSONObject(text) } catch (_: Exception) { null }
                val rawList: JSONArray? = when {
                    parsed?.optJSONArray("plugins") != null -> parsed.optJSONArray("plugins")
                    else -> try { JSONArray(text) } catch (_: Exception) { null }
                }
                if (rawList != null && rawList.length() > 0) {
                    val enriched = enrichMarketplaceEntries(rawList)
                    cacheMarketEntries(enriched)
                    return JSONObject().apply {
                        put("entries", enriched)
                        put("fromFallback", false)
                    }
                }
                lastError = "远程插件索引为空"
            } catch (e: Exception) {
                lastError = e.message ?: e.javaClass.simpleName
            }
        }
        val fallback = builtinFallbackEntries()
        cacheMarketEntries(fallback)
        return JSONObject().apply {
            put("entries", fallback)
            put("fromFallback", true)
            put("error", "离线展示内置插件目录（${lastError.ifBlank { "无法连接索引仓库" }}）")
        }
    }

    fun installFromMarketplace(
        entry: JSONObject,
        installSourceOverride: String? = null,
        repoOverride: String? = null,
        homepageOverride: String? = null
    ): JSONObject {
        val entryRepo = if (entry.has("repo") && !entry.isNull("repo")) normalizeGithubRepoInput(entry.optStr("repo")) else null
        val resolvedRepo = repoOverride ?: entryRepo
        val resolvedHomepage = resolveHomepageUrl(
            homepageOverride ?: entry.optStr("homepage", ""),
            resolvedRepo
        )

        val bundledId = entry.optStr("bundledExampleId", "")
        if (bundledId.isNotBlank()) {
            try {
                return installFromAssetsExample(bundledId, resolvedRepo, resolvedHomepage)
            } catch (_: Exception) {
                // fall through to network install paths
            }
        }

        val zipUrl = entry.optStr("zipUrl", "")
        if (zipUrl.isNotBlank()) {
            if (!zipUrl.startsWith("https://")) throw IllegalArgumentException("插件市场仅允许通过 HTTPS 下载扩展包")
            try {
                val (code, bytes) = httpGet(zipUrl, 15000)
                if (code !in 200..299) throw IllegalArgumentException("下载插件压缩包失败 ($code)")
                return installFromZipBytes(
                    bytes,
                    installSourceOverride ?: "marketplace",
                    resolvedRepo,
                    resolvedHomepage,
                    entry.optStr("coverUrl").ifBlank { null }
                )
            } catch (e: Exception) {
                if (entry.optStr("manifestUrl", "").isBlank() || entry.optStr("mainUrl", "").isBlank()) throw e
            }
        }

        val manifestUrl = entry.optStr("manifestUrl", "")
        val mainUrl = entry.optStr("mainUrl", "")
        if (manifestUrl.isBlank() || mainUrl.isBlank()) {
            throw IllegalArgumentException("该市场插件缺少有效的 zipUrl 或 manifestUrl/mainUrl 下载地址")
        }
        val fetchText = { url: String ->
            if (!url.startsWith("https://")) throw IllegalArgumentException("插件市场仅允许通过 HTTPS 下载扩展文件")
            val (code, bytes) = httpGet(url, 10000)
            if (code !in 200..299) throw IllegalArgumentException("下载失败 ($code)")
            if (bytes.size > MAX_PLUGIN_ASSET_BYTES) throw IllegalArgumentException("插件资源超过 512KB 安全限制")
            bytes
        }
        val manifest = validateManifest(JSONObject(String(fetchText(manifestUrl), Charsets.UTF_8)))
        val files = mutableMapOf<String, ByteArray>()
        files["manifest.json"] = manifest.toString(2).toByteArray(Charsets.UTF_8)
        files[manifest.optStr("main", "main.js")] = fetchText(mainUrl)
        val coverRel = manifest.optStr("cover", "")
        var entryCoverUrl = entry.optStr("coverUrl", "")
        if (coverRel.isNotBlank()) {
            if (entryCoverUrl.isBlank()) {
                entryCoverUrl = manifestUrl.substringBeforeLast('/') + "/" +
                    coverRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
            }
            try {
                files[coverRel] = fetchText(entryCoverUrl)
            } catch (_: Exception) {
                // cover is best-effort
            }
        }
        val stylesUrl = entry.optStr("stylesUrl", "")
        if (stylesUrl.isNotBlank() && manifest.optStr("styles", "").isNotBlank()) {
            files[manifest.optStr("styles")] = fetchText(stylesUrl)
        }
        val manifestBaseUrl = manifestUrl.substringBeforeLast('/')
        val marketComicSources = manifest.optJSONArray("comicSources")
        if (marketComicSources != null) {
            for (i in 0 until marketComicSources.length()) {
                val sourceRel = marketComicSources.getString(i)
                val encodedRel = sourceRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
                val sb = fetchText("$manifestBaseUrl/$encodedRel")
                files[sourceRel] = sb
                val adapterRel = try {
                    JSONObject(String(sb, Charsets.UTF_8).removePrefix("\uFEFF")).optStr("adapter", "").trim().replace('\\', '/')
                } catch (_: Exception) {
                    ""
                }
                if (adapterRel.isNotEmpty() && isSafeRelativeAsset(adapterRel) && !files.containsKey(adapterRel)) {
                    val encodedAdapter = adapterRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
                    files[adapterRel] = fetchText("$manifestBaseUrl/$encodedAdapter")
                }
            }
        }
        return writePluginFiles(
            manifest, files, installSourceOverride ?: "marketplace", resolvedRepo, resolvedHomepage,
            entryCoverUrl.ifBlank { null }
        )
    }

    fun installFromGithubRepo(repoInput: String): JSONObject {
        val repo = normalizeGithubRepoInput(repoInput)
            ?: throw IllegalArgumentException("请输入有效的 GitHub 仓库（格式如 owner/repo 或完整仓库链接）")
        val ghHeaders = mapOf(
            "Accept" to "application/vnd.github+json",
            "User-Agent" to "MoonBeam-Android"
        )
        val homepage = "https://github.com/$repo"

        var branch = "main"
        try {
            val (code, bytes) = httpGet("https://api.github.com/repos/$repo", 8000, ghHeaders)
            if (code in 200..299) {
                val info = JSONObject(String(bytes, Charsets.UTF_8))
                val db = info.optStr("default_branch", "")
                if (db.isNotBlank()) branch = db
            }
        } catch (_: Exception) {}

        // Prefer latest Release .zip asset
        try {
            val (code, bytes) = httpGet("https://api.github.com/repos/$repo/releases/latest", 8000, ghHeaders)
            if (code in 200..299) {
                val rel = JSONObject(String(bytes, Charsets.UTF_8))
                val assets = rel.optJSONArray("assets")
                if (assets != null) {
                    for (i in 0 until assets.length()) {
                        val a = assets.optJSONObject(i) ?: continue
                        val name = a.optStr("name", "")
                        val url = a.optStr("browser_download_url", "")
                        if (name.lowercase().endsWith(".zip") && url.isNotBlank()) {
                            return installFromMarketplace(
                                JSONObject().apply {
                                    put("zipUrl", url)
                                    put("homepage", homepage)
                                },
                                "github",
                                repo,
                                homepage
                            )
                        }
                    }
                }
            }
        } catch (_: Exception) {}

        // Raw file fallback across candidate branches
        val candidateBranches = listOf(branch, "main", "master").distinct()
        var manifest: JSONObject? = null
        var resolvedBranch = branch
        for (candidate in candidateBranches) {
            try {
                val (code, bytes) = httpGet("https://raw.githubusercontent.com/$repo/$candidate/manifest.json", 8000)
                if (code in 200..299) {
                    manifest = validateManifest(JSONObject(String(bytes, Charsets.UTF_8)))
                    resolvedBranch = candidate
                    break
                }
            } catch (_: Exception) {}
        }
        if (manifest == null) {
            throw IllegalArgumentException("未能在仓库 $repo 根目录找到 manifest.json（已检查分支：${candidateBranches.joinToString(", ")}）")
        }

        val mainRel = manifest.optStr("main", "main.js").removePrefix("/")
        val files = mutableMapOf<String, ByteArray>()
        files["manifest.json"] = manifest.toString(2).toByteArray(Charsets.UTF_8)
        val (mainCode, mainBytes) = httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/$mainRel", 10000)
        if (mainCode !in 200..299) throw IllegalArgumentException("下载插件入口文件失败 ($mainCode)")
        files[mainRel] = mainBytes
        val stylesRel = manifest.optStr("styles", "")
        if (stylesRel.isNotBlank()) {
            val (sc, sb) = httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/${stylesRel.removePrefix("/")}", 8000)
            if (sc in 200..299) files[stylesRel] = sb
        }
        val coverRel = manifest.optStr("cover", "")
        var coverUrl: String? = null
        if (coverRel.isNotBlank()) {
            val encoded = coverRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
            coverUrl = "https://raw.githubusercontent.com/$repo/$resolvedBranch/$encoded"
            try {
                val (cc, cb) = httpGet(coverUrl, 8000)
                if (cc in 200..299 && cb.size <= MAX_PLUGIN_ASSET_BYTES) files[coverRel] = cb
            } catch (_: Exception) {
                // cover is best-effort
            }
        }
        val siteProfiles = manifest.optJSONArray("siteProfiles")
        if (siteProfiles != null) {
            for (i in 0 until siteProfiles.length()) {
                val profileRel = siteProfiles.getString(i)
                val encodedProfile = profileRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
                val (pc, pb) = httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/$encodedProfile", 10000)
                if (pc !in 200..299) throw IllegalArgumentException("下载文档站画像失败 ($pc)")
                files[profileRel] = pb
                val adapterRel = try {
                    JSONObject(String(pb, Charsets.UTF_8).removePrefix("\uFEFF")).optStr("adapter", "").trim().replace('\\', '/')
                } catch (_: Exception) {
                    ""
                }
                if (adapterRel.isNotEmpty() && isSafeRelativeAsset(adapterRel) && !files.containsKey(adapterRel)) {
                    val encodedAdapter = adapterRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
                    val (ac, ab) = httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/$encodedAdapter", 10000)
                    if (ac !in 200..299) throw IllegalArgumentException("下载文档站适配器失败 ($ac)")
                    files[adapterRel] = ab
                }
            }
        }
        val comicSources = manifest.optJSONArray("comicSources")
        if (comicSources != null) {
            for (i in 0 until comicSources.length()) {
                val sourceRel = comicSources.getString(i)
                val encodedSource = sourceRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
                val (sc, sb) = httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/$encodedSource", 10000)
                if (sc !in 200..299) throw IllegalArgumentException("下载漫画图源失败 ($sc)")
                files[sourceRel] = sb
                val adapterRel = try {
                    JSONObject(String(sb, Charsets.UTF_8).removePrefix("\uFEFF")).optStr("adapter", "").trim().replace('\\', '/')
                } catch (_: Exception) {
                    ""
                }
                if (adapterRel.isNotEmpty() && isSafeRelativeAsset(adapterRel) && !files.containsKey(adapterRel)) {
                    val encodedAdapter = adapterRel.split('/').joinToString("/") { android.net.Uri.encode(it) }
                    val (ac, ab) = httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/$encodedAdapter", 10000)
                    if (ac !in 200..299) throw IllegalArgumentException("下载漫画图源适配器失败 ($ac)")
                    files[adapterRel] = ab
                }
            }
        }
        return writePluginFiles(manifest, files, "github", repo, homepage, coverUrl)
    }

    // ---------- update checking ----------

    private fun checkGithubRepoLatest(repo: String): JSONObject {
        val ghHeaders = mapOf(
            "Accept" to "application/vnd.github+json",
            "User-Agent" to "MoonBeam-Android"
        )

        val readRawManifest = { branches: List<String> ->
            var found: JSONObject? = null
            for (b in branches) {
                try {
                    val (code, bytes) = httpGet("https://raw.githubusercontent.com/$repo/$b/manifest.json", 8000)
                    if (code in 200..299) {
                        found = validateManifest(JSONObject(String(bytes, Charsets.UTF_8)))
                        break
                    }
                } catch (_: Exception) {}
            }
            found
        }

        // Step 1: latest release with .zip asset
        try {
            val (code, bytes) = httpGet("https://api.github.com/repos/$repo/releases/latest", 8000, ghHeaders)
            if (code in 200..299) {
                val rel = JSONObject(String(bytes, Charsets.UTF_8))
                val tag = rel.optStr("tag_name", "").trim().removePrefix("v").removePrefix("V")
                var hasZip = false
                val assets = rel.optJSONArray("assets")
                if (assets != null) {
                    for (i in 0 until assets.length()) {
                        val a = assets.optJSONObject(i) ?: continue
                        if (a.optStr("name", "").lowercase().endsWith(".zip") && a.optStr("browser_download_url", "").isNotBlank()) {
                            hasZip = true
                            break
                        }
                    }
                }
                if (Regex("^\\d+\\.\\d+\\.\\d+").containsMatchIn(tag) && hasZip) {
                    val result = JSONObject().apply {
                        put("latestVersion", tag)
                        put("releaseUrl", rel.optStr("html_url", "").ifBlank { "https://github.com/$repo/releases" })
                    }
                    try {
                        val rawManifest = readRawManifest(listOf("main", "master"))
                        if (rawManifest != null) {
                            result.put("permissions", rawManifest.optJSONArray("permissions") ?: JSONArray())
                        }
                    } catch (_: Exception) {}
                    return result
                }
            }
        } catch (_: Exception) {}

        // Step 2: raw manifest probing
        val branches = mutableListOf<String>()
        try {
            val (code, bytes) = httpGet("https://api.github.com/repos/$repo", 8000, ghHeaders)
            if (code in 200..299) {
                val db = JSONObject(String(bytes, Charsets.UTF_8)).optStr("default_branch", "")
                if (db.isNotBlank()) branches.add(db)
            }
        } catch (_: Exception) {}
        branches.add("main")
        branches.add("master")
        val rawManifest = readRawManifest(branches.distinct())
        if (rawManifest != null) {
            return JSONObject().apply {
                put("latestVersion", rawManifest.optStr("version"))
                put("releaseUrl", "https://github.com/$repo")
                put("permissions", rawManifest.optJSONArray("permissions") ?: JSONArray())
            }
        }
        throw IllegalStateException("无法从 GitHub 仓库 $repo 获取有效的插件版本信息")
    }

    fun checkPluginUpdates(pluginId: String?): JSONObject {
        val marketIndex = fetchMarketplaceIndex()
        val entries = marketIndex.optJSONArray("entries") ?: JSONArray()
        val installed = listInstalled()
        val items = JSONObject()

        for (i in 0 until installed.length()) {
            val p = installed.getJSONObject(i)
            val manifest = p.getJSONObject("manifest")
            val id = manifest.optStr("id")
            if (pluginId != null && id != pluginId) continue

            val homepageUrl = resolveHomepageUrl(
                manifest.optStr("homepage", "").ifBlank { p.optStr("homepage", "") },
                p.optStr("repo", "").ifBlank { null }
            )

            var marketEntry: JSONObject? = null
            for (j in 0 until entries.length()) {
                val e = entries.getJSONObject(j)
                if (e.optStr("id") == id) {
                    marketEntry = e
                    break
                }
            }

            if (marketEntry != null) {
                val cmp = compareSemver(marketEntry.optStr("version", "0.0.0"), manifest.optStr("version", "0.0.0"))
                val currentPerms = manifestPermissionsList(manifest)
                val newPerms = JSONArray()
                val entryPerms = marketEntry.optJSONArray("permissions") ?: JSONArray()
                for (j in 0 until entryPerms.length()) {
                    val perm = entryPerms.optString(j, "")
                    if (perm !in currentPerms) newPerms.put(perm)
                }
                val resolvedHomepage = homepageUrl ?: resolveHomepageUrl(
                    marketEntry.optStr("homepage", ""),
                    marketEntry.optStr("repo", "").ifBlank { null }
                )
                items.put(id, JSONObject().apply {
                    put("pluginId", id)
                    put("currentVersion", manifest.optStr("version"))
                    put("latestVersion", marketEntry.optStr("version"))
                    put("status", if (cmp > 0) "update-available" else "up-to-date")
                    put("source", "marketplace")
                    if (resolvedHomepage != null) {
                        put("homepageUrl", resolvedHomepage)
                        put("releaseUrl", resolvedHomepage)
                    }
                    put("newPermissions", newPerms)
                    put("marketEntry", marketEntry)
                })
                continue
            }

            val githubRepo = if (p.optStr("repo", "").isNotBlank()) {
                normalizeGithubRepoInput(p.optStr("repo"))
            } else {
                extractGithubRepoFromUrl(homepageUrl)
            }

            if (githubRepo != null) {
                try {
                    val latest = checkGithubRepoLatest(githubRepo)
                    val cmp = compareSemver(latest.optStr("latestVersion", "0.0.0"), manifest.optStr("version", "0.0.0"))
                    val currentPerms = manifestPermissionsList(manifest)
                    val newPerms = JSONArray()
                    val latestPerms = latest.optJSONArray("permissions")
                    if (latestPerms != null) {
                        for (j in 0 until latestPerms.length()) {
                            val perm = latestPerms.optString(j, "")
                            if (perm !in currentPerms) newPerms.put(perm)
                        }
                    }
                    items.put(id, JSONObject().apply {
                        put("pluginId", id)
                        put("currentVersion", manifest.optStr("version"))
                        put("latestVersion", latest.optStr("latestVersion"))
                        put("status", if (cmp > 0) "update-available" else "up-to-date")
                        put("source", "github")
                        put("githubRepo", githubRepo)
                        put("homepageUrl", homepageUrl ?: "https://github.com/$githubRepo")
                        put("releaseUrl", latest.optStr("releaseUrl"))
                        put("newPermissions", newPerms)
                    })
                } catch (e: Exception) {
                    items.put(id, JSONObject().apply {
                        put("pluginId", id)
                        put("currentVersion", manifest.optStr("version"))
                        put("status", "error")
                        put("source", "github")
                        put("githubRepo", githubRepo)
                        put("homepageUrl", homepageUrl ?: "https://github.com/$githubRepo")
                        put("error", e.message ?: e.javaClass.simpleName)
                    })
                }
            } else {
                items.put(id, JSONObject().apply {
                    put("pluginId", id)
                    put("currentVersion", manifest.optStr("version"))
                    put("status", "unsupported")
                    if (homepageUrl != null) put("homepageUrl", homepageUrl)
                })
            }
        }

        return JSONObject().apply {
            put("checkedAt", System.currentTimeMillis())
            put("items", items)
            put("marketplaceFromFallback", marketIndex.optBoolean("fromFallback", false))
            if (marketIndex.has("error")) put("marketplaceError", marketIndex.optStr("error"))
        }
    }

    fun updateInstalledPlugin(pluginId: String): JSONObject {
        val result = checkPluginUpdates(pluginId)
        val item = result.optJSONObject("items")?.optJSONObject(pluginId)
            ?: throw IllegalArgumentException("未找到已安装插件：$pluginId")
        when {
            item.optStr("source") == "marketplace" && item.optJSONObject("marketEntry") != null -> {
                return installFromMarketplace(item.getJSONObject("marketEntry"))
            }
            item.optStr("source") == "github" && item.optStr("githubRepo", "").isNotBlank() -> {
                return installFromGithubRepo(item.optStr("githubRepo"))
            }
            else -> throw IllegalArgumentException("该插件暂不支持自动检查更新（未关联插件市场或 GitHub 仓库）")
        }
    }

    // ---------- plugin cover artwork (#64) ----------

    private fun coverDataUrl(bytes: ByteArray): String? {
        if (bytes.isEmpty() || bytes.size > MAX_PLUGIN_ASSET_BYTES) return null
        val mime = when {
            bytes.size >= 8 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() &&
                bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte() -> "image/png"
            bytes.size >= 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte() -> "image/jpeg"
            bytes.size >= 12 && bytes[0] == 'R'.code.toByte() && bytes[1] == 'I'.code.toByte() &&
                bytes[2] == 'F'.code.toByte() && bytes[3] == 'F'.code.toByte() &&
                bytes[8] == 'W'.code.toByte() && bytes[9] == 'E'.code.toByte() &&
                bytes[10] == 'B'.code.toByte() && bytes[11] == 'P'.code.toByte() -> "image/webp"
            bytes.size >= 6 && bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() && bytes[2] == 'F'.code.toByte() -> "image/gif"
            else -> return null
        }
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return "data:$mime;base64,$b64"
    }

    private val remoteCoverCache = java.util.concurrent.ConcurrentHashMap<String, String>()

    private fun fetchRemoteCover(url: String): String? {
        if (!isPublicPluginAssetHost(url)) return null
        if (remoteCoverCache.containsKey(url)) return remoteCoverCache[url]
        val result = try {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    instanceFollowRedirects = false
                    connectTimeout = 6000
                    readTimeout = 6000
                    setRequestProperty("User-Agent", "MoonBeam-Android")
                }
                if (conn.responseCode !in 200..299) null
                else {
                    var overflow = false
                    val bytes = conn.inputStream.use { stream ->
                        val out = ByteArrayOutputStream()
                        val buf = ByteArray(16 * 1024)
                        var total = 0
                        while (true) {
                            val read = stream.read(buf)
                            if (read < 0) break
                            total += read
                            if (total > MAX_PLUGIN_ASSET_BYTES) {
                                overflow = true
                                break
                            }
                            out.write(buf, 0, read)
                        }
                        out.toByteArray()
                    }
                    if (overflow) null else coverDataUrl(bytes)
                }
            } finally {
                try { conn?.disconnect() } catch (_: Exception) {}
            }
        } catch (_: Exception) {
            null
        }
        // Cache only successes — transient failures must be retried on the next read.
        if (result != null) {
            if (remoteCoverCache.size >= 64) {
                remoteCoverCache.keys.firstOrNull()?.let { remoteCoverCache.remove(it) }
            }
            remoteCoverCache[url] = result
        }
        return result
    }

    private fun readBundledExampleCover(entry: JSONObject): String? {
        val bundledId = entry.optStr("bundledExampleId", "")
        if (bundledId.isBlank()) return null
        val safeId = bundledId.replace(Regex("[^a-zA-Z0-9._-]"), "")
        var coverRel = entry.optStr("cover", "")
        try {
            context.assets.open("examples/$safeId/manifest.json").use { stream ->
                val manifest = JSONObject(String(stream.readBytes(), Charsets.UTF_8).removePrefix("﻿"))
                val declared = manifest.optStr("cover", "")
                if (declared.isNotBlank()) coverRel = declared
            }
        } catch (_: Exception) {}
        coverRel = coverRel.replace('\\', '/').replace(Regex("^(?:\\./)+"), "").ifBlank { "cover.webp" }
        val safeRel = coverRel.split('/')
            .filter { it.matches(Regex("[a-zA-Z0-9._-]+")) && it != ".." }
            .joinToString("/")
        if (safeRel.isBlank()) return null
        return try {
            context.assets.open("examples/$safeId/$safeRel").use { stream ->
                coverDataUrl(stream.readBytes())
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun findMarketEntry(pluginId: String): JSONObject? {
        lastMarketEntries[pluginId]?.let { return it }
        val fallback = builtinFallbackEntries()
        for (i in 0 until fallback.length()) {
            val entry = fallback.optJSONObject(i) ?: continue
            if (entry.optStr("id") == pluginId) return entry
        }
        return try {
            val entries = fetchMarketplaceIndex().optJSONArray("entries") ?: return null
            for (i in 0 until entries.length()) {
                val entry = entries.optJSONObject(i) ?: continue
                if (entry.optStr("id") == pluginId) return entry
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    fun readPluginCover(pluginId: String, marketplace: Boolean): String? {
        var installed: JSONObject? = null
        if (!marketplace) {
            val arr = listInstalled()
            for (i in 0 until arr.length()) {
                val candidate = arr.getJSONObject(i)
                if (candidate.getJSONObject("manifest").optStr("id") == pluginId) {
                    installed = candidate
                    break
                }
            }
            if (installed != null) {
                val manifest = installed.getJSONObject("manifest")
                val coverRel = manifest.optStr("cover", "").replace('\\', '/')
                if (coverRel.isNotEmpty() && isSafeRelativeAsset(coverRel)) {
                    val coverFile = File(File(pluginsDir, installed.optStr("dirName")), coverRel).canonicalFile
                    val pluginRoot = File(pluginsDir, installed.optStr("dirName")).canonicalFile
                    if (isInsideDir(coverFile, pluginRoot) && coverFile.exists() && coverFile.length() <= MAX_PLUGIN_ASSET_BYTES) {
                        coverDataUrl(coverFile.readBytes())?.let { return it }
                    }
                }
                val installedCoverUrl = installed.optStr("coverUrl", "")
                if (installedCoverUrl.isNotBlank()) {
                    fetchRemoteCover(installedCoverUrl)?.let { return it }
                }
            }
        }

        val entry = findMarketEntry(pluginId)
        if (entry != null) {
            readBundledExampleCover(entry)?.let { return it }
        }
        val entryCoverUrl = entry?.optStr("coverUrl", "").orEmpty()
        if (entryCoverUrl.isNotBlank()) {
            fetchRemoteCover(entryCoverUrl)?.let { return it }
        }
        return null
    }

    // ---------- lifecycle / config / proxy ----------

    fun setEnabled(pluginId: String, enabled: Boolean): JSONArray {
        val arr = listInstalled()
        var existing: JSONObject? = null
        for (i in 0 until arr.length()) {
            val rec = arr.getJSONObject(i)
            if (rec.getJSONObject("manifest").optStr("id") == pluginId) {
                existing = rec
                break
            }
        }
        if (existing != null) {
            val metaMap = readMetaMap()
            val prevMeta = metaMap.optJSONObject(pluginId)
            metaMap.put(pluginId, JSONObject().apply {
                put("enabled", enabled)
                put("installSource", existing.optStr("installSource", "local"))
                put("installedAt", existing.optLong("installedAt", System.currentTimeMillis()))
                // Toggling enabled must not reshuffle the plugin list order.
                put("updatedAt", prevMeta?.optLong("updatedAt", existing.optLong("updatedAt", System.currentTimeMillis()))
                    ?: existing.optLong("updatedAt", System.currentTimeMillis()))
                put("dirName", existing.optStr("dirName"))
                val repo = existing.optStr("repo", "").ifBlank { prevMeta?.optStr("repo", "") ?: "" }
                if (repo.isNotBlank()) put("repo", repo)
                val hp = prevMeta?.optStr("homepage", "") ?: ""
                if (hp.isNotBlank()) put("homepage", hp)
                val coverUrl = prevMeta?.optStr("coverUrl", "") ?: ""
                if (coverUrl.isNotBlank()) put("coverUrl", coverUrl)
            })
            writeMetaMap(metaMap)
        }
        return listInstalled()
    }

    fun uninstall(pluginId: String): JSONArray {
        val arr = listInstalled()
        for (i in 0 until arr.length()) {
            val rec = arr.getJSONObject(i)
            if (rec.getJSONObject("manifest").optStr("id") == pluginId) {
                val targetDir = File(pluginsDir, rec.optStr("dirName"))
                if (isInsideDir(targetDir, pluginsDir) && targetDir.exists()) {
                    targetDir.deleteRecursively()
                }
                break
            }
        }
        val metaMap = readMetaMap()
        metaMap.remove(pluginId)
        writeMetaMap(metaMap)
        return listInstalled()
    }

    private fun safeConfigFile(pluginId: String): File {
        val safeId = pluginId.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        return File(configDir, "$safeId.json")
    }

    fun getConfig(pluginId: String): JSONObject {
        val file = safeConfigFile(pluginId)
        if (!isInsideDir(file, configDir) || !file.exists()) return JSONObject()
        return try {
            JSONObject(file.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
    }

    fun saveConfig(pluginId: String, data: JSONObject) {
        val file = safeConfigFile(pluginId)
        if (!isInsideDir(file, configDir)) return
        file.writeText(data.toString(2), Charsets.UTF_8)
    }

    private fun assertPluginPermission(pluginId: String, permission: String): String? {
        val arr = listInstalled()
        for (i in 0 until arr.length()) {
            val rec = arr.getJSONObject(i)
            val manifest = rec.getJSONObject("manifest")
            if (manifest.optStr("id") == pluginId) {
                if (!rec.optBoolean("enabled", true)) return "插件未安装或未启用。"
                if (permission !in manifestPermissionsList(manifest)) {
                    return "插件未在 manifest.json 中声明权限「$permission」。"
                }
                return null
            }
        }
        return "插件未安装或未启用。"
    }

    private fun isLoopbackHost(host: String): Boolean {
        val cleaned = host.trim().lowercase(Locale.ROOT).removePrefix("[").removeSuffix("]")
        return cleaned == "localhost" || cleaned == "127.0.0.1" || cleaned == "::1"
    }

    private fun resolveProxyTimeoutMs(url: URL, init: JSONObject?): Int {
        val maxMs = if (isLoopbackHost(url.host ?: "")) MAX_LOCAL_PROXY_TIMEOUT_MS else MAX_REMOTE_PROXY_TIMEOUT_MS
        val requested = if (init != null && init.has("timeoutMs") && !init.isNull("timeoutMs")) {
            init.optDouble("timeoutMs", Double.NaN)
        } else {
            Double.NaN
        }
        if (requested.isNaN() || requested.isInfinite()) return DEFAULT_PROXY_TIMEOUT_MS
        return requested.toInt().coerceIn(1_000, maxMs)
    }

    fun proxyFetch(pluginId: String, rawUrl: String, init: JSONObject?): JSONObject {
        val denied = assertPluginPermission(pluginId, "network:fetch")
        if (denied != null) {
            return JSONObject().apply {
                put("ok", false); put("status", 403); put("body", ""); put("error", denied)
            }
        }
        val url = try { URL(rawUrl) } catch (_: Exception) { null }
        if (url == null || (url.protocol != "http" && url.protocol != "https")) {
            return JSONObject().apply {
                put("ok", false); put("status", 400); put("body", ""); put("error", "仅允许 http/https 协议请求")
            }
        }
        val timeoutMs = resolveProxyTimeoutMs(url, init)
        val wantsBase64 = init?.optStr("responseType", "text") == "base64"
        val maxBytes = if (wantsBase64) MAX_PROXY_BINARY_BYTES else MAX_PROXY_RESPONSE_BYTES
        var conn: HttpURLConnection? = null
        return try {
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = init?.optStr("method", "GET")?.ifBlank { "GET" } ?: "GET"
                connectTimeout = timeoutMs.coerceAtMost(30_000)
                readTimeout = timeoutMs
                val headers = init?.optJSONObject("headers")
                if (headers != null) {
                    val keys = headers.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        setRequestProperty(k, headers.optStr(k, ""))
                    }
                }
                val body = init?.optStr("body", "")
                if (!body.isNullOrBlank()) {
                    doOutput = true
                }
            }
            val bodyText = init?.optStr("body", "")
            if (!bodyText.isNullOrBlank()) {
                conn.outputStream.use { it.write(bodyText.toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val respHeaders = JSONObject()
            conn.headerFields?.forEach { (k, vals) ->
                if (!k.isNullOrBlank() && !vals.isNullOrEmpty()) {
                    respHeaders.put(k.lowercase(Locale.ROOT), vals.joinToString(", "))
                }
            }
            val contentType = conn.contentType ?: respHeaders.optString("content-type", "")
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            var overflow = false
            val bytes = stream?.use {
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var read: Int
                var total = 0
                while (it.read(buf).also { read = it } != -1) {
                    if (total + read > maxBytes) {
                        if (wantsBase64) {
                            overflow = true
                            break
                        }
                        val remain = maxBytes - total
                        if (remain > 0) out.write(buf, 0, remain)
                        break
                    }
                    out.write(buf, 0, read)
                    total += read
                }
                out.toByteArray()
            } ?: ByteArray(0)
            if (wantsBase64 && overflow) {
                return JSONObject().apply {
                    put("ok", false)
                    put("status", 413)
                    put("body", "")
                    put("contentType", contentType)
                    put("headers", respHeaders)
                    put("error", "响应体积超过 4 MiB 上限")
                }
            }
            JSONObject().apply {
                put("ok", code in 200..299)
                put("status", code)
                if (wantsBase64) {
                    put("body", "")
                    put("bodyBase64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                } else {
                    put("body", String(bytes, Charsets.UTF_8).take(MAX_PROXY_RESPONSE_BYTES))
                }
                put("contentType", contentType)
                put("headers", respHeaders)
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", 0)
                put("body", "")
                put("error", e.message ?: e.javaClass.simpleName)
            }
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    private fun validatePluginAiOptions(
        pluginId: String,
        prompt: String,
        options: JSONObject?
    ): Pair<String?, JSONObject?> {
        val denied = assertPluginPermission(pluginId, "ai:chat")
        if (denied != null) return Pair(denied, null)
        val cleaned = prompt.trim()
        if (cleaned.isEmpty()) return Pair("prompt 不能为空", null)
        val rawImage = options?.optStr("imageDataUrl", "")?.trim() ?: ""
        var imageDataUrl: String? = null
        if (rawImage.isNotEmpty()) {
            val visionDenied = assertPluginPermission(pluginId, "ai:vision")
            if (visionDenied != null) return Pair(visionDenied, null)
            if (!Regex("^data:image/[a-z0-9.+-]+;base64,[a-z0-9+/=\\s]+$", RegexOption.IGNORE_CASE).matches(rawImage) ||
                rawImage.length > MAX_PLUGIN_IMAGE_DATA_URL_CHARS
            ) {
                return Pair("仅支持不超过 10 MiB 的 base64 data:image/* 图片", null)
            }
            imageDataUrl = rawImage
        }
        val validated = JSONObject().apply {
            put("prompt", cleaned)
            val sys = options?.optStr("systemPrompt", "")?.trim() ?: ""
            if (sys.isNotEmpty()) put("systemPrompt", sys)
            put("useFastModel", if (imageDataUrl != null) false else (options?.optBoolean("useFastModel", true) ?: true))
            if (imageDataUrl != null) put("imageDataUrl", imageDataUrl)
            if (options != null && options.has("temperature") && !options.isNull("temperature")) {
                val t = options.optDouble("temperature", Double.NaN)
                if (!t.isNaN() && !t.isInfinite()) put("temperature", t.coerceIn(0.0, 2.0))
            }
            if (options != null && options.has("maxTokens") && !options.isNull("maxTokens")) {
                val m = options.optInt("maxTokens", 0)
                if (m > 0) put("maxTokens", m.coerceAtMost(32768))
            }
        }
        return Pair(null, validated)
    }

    fun proxyAiComplete(pluginId: String, prompt: String, options: JSONObject?, llmClient: LlmClient): JSONObject {
        val (err, validated) = validatePluginAiOptions(pluginId, prompt, options)
        if (err != null || validated == null) {
            return JSONObject().apply { put("ok", false); put("error", err ?: "无效请求") }
        }
        return llmClient.completeOnce(
            prompt = validated.getString("prompt"),
            systemPrompt = validated.optStr("systemPrompt", "").ifBlank { null },
            useFastModel = validated.optBoolean("useFastModel", true),
            imageDataUrl = validated.optStr("imageDataUrl", "").ifBlank { null },
            temperature = if (validated.has("temperature")) validated.getDouble("temperature") else null,
            maxTokens = if (validated.has("maxTokens")) validated.getInt("maxTokens") else null
        )
    }

    fun proxyAiStreamStart(
        pluginId: String,
        requestId: String,
        prompt: String,
        options: JSONObject?,
        llmClient: LlmClient,
        emit: (JSONObject) -> Unit
    ): JSONObject {
        val cleanReqId = requestId.trim()
        if (cleanReqId.isEmpty()) {
            return JSONObject().apply { put("ok", false); put("error", "requestId 不能为空") }
        }
        val (err, validated) = validatePluginAiOptions(pluginId, prompt, options)
        if (err != null || validated == null) {
            return JSONObject().apply { put("ok", false); put("error", err ?: "无效请求") }
        }
        val messages = JSONArray()
        val sys = validated.optStr("systemPrompt", "")
        if (sys.isNotEmpty()) {
            messages.put(JSONObject().apply { put("role", "system"); put("content", sys) })
        }
        messages.put(JSONObject().apply { put("role", "user"); put("content", validated.getString("prompt")) })
        val req = JSONObject().apply {
            put("requestId", cleanReqId)
            put("messages", messages)
            put("useFastModel", validated.optBoolean("useFastModel", true))
            val img = validated.optStr("imageDataUrl", "")
            if (img.isNotEmpty()) put("imageBase64", img)
            if (validated.has("temperature")) put("temperature", validated.getDouble("temperature"))
            if (validated.has("maxTokens")) put("maxTokens", validated.getInt("maxTokens"))
        }
        activePluginAiStreams.add(cleanReqId)
        llmClient.streamChat(req) { ev ->
            when (ev.optString("type")) {
                "delta" -> emit(JSONObject().apply {
                    put("requestId", cleanReqId)
                    put("type", "delta")
                    put("delta", ev.optString("delta", ""))
                })
                "done" -> {
                    activePluginAiStreams.remove(cleanReqId)
                    emit(JSONObject().apply {
                        put("requestId", cleanReqId)
                        put("type", "done")
                        put("fullText", ev.optString("fullText", ""))
                    })
                }
                "error" -> {
                    activePluginAiStreams.remove(cleanReqId)
                    emit(JSONObject().apply {
                        put("requestId", cleanReqId)
                        put("type", "error")
                        put("error", ev.optString("error", "模型调用失败"))
                    })
                }
            }
        }
        return JSONObject().apply { put("ok", true) }
    }

    fun proxyAiStreamAbort(requestId: String, llmClient: LlmClient) {
        val cleanReqId = requestId.trim()
        if (cleanReqId.isEmpty() || !activePluginAiStreams.remove(cleanReqId)) return
        llmClient.abort(cleanReqId)
    }
}
