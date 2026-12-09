package com.moonbeam.reader

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class LlmClient(
    private val settingsStore: SettingsStore,
    private val rootDir: File
) {
    private val executor = Executors.newCachedThreadPool()
    private val activeControllers = ConcurrentHashMap<String, Pair<AtomicBoolean, HttpURLConnection?>>()
    private val activeSessionRequests = ConcurrentHashMap<String, String>()
    private val unsupportedStreamOptionsUrls = ConcurrentHashMap.newKeySet<String>()
    private val strictParamModels = ConcurrentHashMap.newKeySet<String>()

    private fun JSONObject?.optNonNullString(key: String, fallback: String = ""): String {
        if (this == null || !has(key) || isNull(key)) return fallback
        val v = opt(key)
        return if (v is String) v else fallback
    }

    private fun extractDeltaText(container: JSONObject?): String {
        if (container == null || !container.has("content") || container.isNull("content")) return ""
        return when (val content = container.opt("content")) {
            is String -> content
            is JSONArray -> buildString {
                for (i in 0 until content.length()) {
                    val part = content.optJSONObject(i) ?: continue
                    val text = part.optNonNullString("text")
                    if (text.isNotEmpty()) append(text)
                }
            }
            else -> ""
        }
    }

    private fun resolveImageDataUrl(req: JSONObject): String? {
        val b64 = req.optNonNullString("imageBase64").trim()
        if (b64.isNotEmpty()) {
            return if (b64.startsWith("data:")) b64 else "data:image/png;base64,$b64"
        }
        val rel = req.optNonNullString("imagePath").trim()
        if (rel.isNotEmpty()) {
            val capturesDir = File(rootDir, "captures").canonicalFile.toPath()
            val target = File(rootDir, rel).canonicalFile
            val tPath = target.toPath()
            if (tPath != capturesDir && tPath.startsWith(capturesDir) && target.exists() && target.isFile) {
                val encoded = Base64.encodeToString(target.readBytes(), Base64.NO_WRAP)
                return "data:image/png;base64,$encoded"
            }
        }
        return null
    }

    private fun isLocalEndpoint(baseUrl: String): Boolean {
        return Regex("^https?://(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1])", RegexOption.IGNORE_CASE)
            .containsMatchIn(baseUrl.trim())
    }

    private fun buildCompletionsUrl(baseUrl: String): String {
        val trimmed = baseUrl.trim().trimEnd('/')
        return if (trimmed.endsWith("/chat/completions")) trimmed else "$trimmed/chat/completions"
    }

    private fun buildModelsUrl(baseUrl: String): String {
        val trimmed = baseUrl.trim().trimEnd('/').removeSuffix("/chat/completions")
        return if (trimmed.endsWith("/models")) trimmed else "$trimmed/models"
    }

    private fun formatHttpError(status: Int, body: String, hasImage: Boolean = false, isDedicatedVision: Boolean = false): String {
        val lower = body.lowercase()
        if (status == 401) return "鉴权失败 (401)：请检查设置中的 API Key 是否正确或已过期。"
        if (status == 403) return "访问被拒绝 (403)：当前 API Key 权限不足或被服务商拦截。"
        if (status == 404) return "接口或模型不存在 (404)：请核对 Base URL（通常以 /v1 结尾）和模型名称是否正确。"
        if (status == 429) return "请求过于频繁或额度不足 (429)：请稍后重试或检查账户余额。"
        if (hasImage && (status == 400 || status == 422) &&
            (lower.contains("image") || lower.contains("vision") || lower.contains("multimodal") || lower.contains("content"))
        ) {
            return if (isDedicatedVision) {
                "当前视觉模型不支持该图片输入或请求参数有误，请在「设置 → 模型接口 → 视觉模型」中核对支持多模态的模型名称。"
            } else {
                "当前主力模型不支持图片输入，请在「设置 → 模型接口」中单独配置支持识图的视觉模型（如 gpt-4o、gemini-2.5-flash、claude-3-5-sonnet、qwen-vl-max）。"
            }
        }
        return "模型接口返回错误 ($status)${if (body.isNotBlank()) "：${body.trim().take(240)}" else ""}"
    }

    // OpenAI reasoning models reject sampling parameters and the legacy max_tokens field.
    private fun isReasoningModel(model: String): Boolean {
        val name = model.trim().lowercase().replace(Regex("^[^/]+/"), "")
        return Regex("^(?:o[1-9](?:-|$)|gpt-5)").containsMatchIn(name)
    }

    private fun isUnsupportedSamplingParamError(status: Int, bodyText: String): Boolean {
        if (status != 400 && status != 422) return false
        val lower = bodyText.lowercase()
        return (lower.contains("temperature") || lower.contains("max_tokens")) &&
            (lower.contains("unsupported") || lower.contains("not supported") || lower.contains("max_completion_tokens"))
    }

    private fun isUnsupportedStreamOptionsError(status: Int, bodyText: String): Boolean {
        if (status != 400 && status != 422) return false
        val lower = bodyText.lowercase()
        return lower.contains("stream_options") ||
            lower.contains("include_usage") ||
            lower.contains("extra_forbidden") ||
            lower.contains("additional properties") ||
            lower.contains("unknown field") ||
            lower.contains("unrecognized")
    }

    private fun parseUsage(raw: JSONObject?): JSONObject? {
        if (raw == null) return null
        fun intValue(key: String): Int? {
            val value = raw.opt(key)
            return if (value is Number && value.toInt() >= 0) value.toInt() else null
        }
        val input = intValue("prompt_tokens") ?: return null
        val details = raw.optJSONObject("prompt_tokens_details")
        val cachedDetails = details?.opt("cached_tokens")
        val cached = when {
            cachedDetails is Number && cachedDetails.toInt() >= 0 -> cachedDetails.toInt()
            else -> intValue("prompt_cache_hit_tokens") ?: intValue("cache_read_input_tokens")
        }
        return JSONObject().apply {
            put("inputTokens", input)
            if (cached != null) put("cachedInputTokens", cached)
            intValue("completion_tokens")?.let { put("outputTokens", it) }
        }
    }

    // Saves whatever a tutor request has streamed so far; used when it is stopped mid-answer.
    private val tutorFinalizers = ConcurrentHashMap<String, () -> JSONObject?>()

    fun abort(requestId: String, keepPartial: Boolean = true): JSONObject? {
        val wasTutor = activeSessionRequests.remove(requestId) != null
        val finalize = tutorFinalizers.remove(requestId)
        val pair = activeControllers.remove(requestId)
        if (pair != null) {
            pair.first.set(true)
            try { pair.second?.disconnect() } catch (_: Exception) {}
        }
        if (!wasTutor || !keepPartial || finalize == null) return null
        return try { finalize() } catch (_: Exception) { null }
    }

    fun abortSession(sessionId: String, keepPartial: Boolean = true) {
        for ((requestId, activeSessionId) in activeSessionRequests.entries.toList()) {
            if (activeSessionId == sessionId) abort(requestId, keepPartial)
        }
    }

    fun abortAll() {
        for (id in activeControllers.keys.toList()) abort(id, false)
        activeSessionRequests.clear()
        tutorFinalizers.clear()
    }

    fun shutdown() {
        abortAll()
        executor.shutdownNow()
    }

    private fun httpRequest(
        url: String,
        method: String = "GET",
        body: String? = null,
        headers: Map<String, String> = emptyMap(),
        connectTimeoutMs: Int = 10000,
        readTimeoutMs: Int = 15000
    ): Pair<Int, String> {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                instanceFollowRedirects = true
                for ((key, value) in headers) setRequestProperty(key, value)
                if (body != null) doOutput = true
            }
            if (body != null) {
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = try { stream?.bufferedReader()?.readText() ?: "" } catch (_: Exception) { "" }
            code to text
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    private fun decodeHtmlEntities(input: String): String {
        return input
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&nbsp;", " ")
            .replace(Regex("<[^>]+>"), "")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    private fun unwrapDuckDuckGoUrl(rawHref: String): String {
        return try {
            val normalized = if (rawHref.startsWith("//")) "https:$rawHref" else rawHref
            val url = URL(URL("https://html.duckduckgo.com"), normalized)
            val query = url.query ?: return url.toString()
            for (part in query.split('&')) {
                val idx = part.indexOf('=')
                if (idx <= 0) continue
                val key = URLDecoder.decode(part.substring(0, idx), "UTF-8")
                if (key == "uddg") {
                    return URLDecoder.decode(part.substring(idx + 1), "UTF-8")
                }
            }
            url.toString()
        } catch (_: Exception) {
            rawHref
        }
    }

    private fun searchResult(title: String, url: String, snippet: String): JSONObject {
        return JSONObject().apply {
            put("title", title)
            put("url", url)
            put("snippet", snippet)
        }
    }

    private fun searchDuckDuckGo(query: String): JSONArray {
        val encodedBody = "q=${URLEncoder.encode(query, "UTF-8")}&kl=wt-wt"
        val (code, html) = httpRequest(
            "https://html.duckduckgo.com/html/",
            method = "POST",
            body = encodedBody,
            headers = mapOf(
                "Content-Type" to "application/x-www-form-urlencoded",
                "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
            )
        )
        if (code !in 200..299) throw IllegalStateException("DuckDuckGo 搜索失败 ($code)")
        val results = JSONArray()
        val linkRegex = Regex("<a[^>]*class=\"[^\"]*result__a[^\"]*\"[^>]*href=\"([^\"]+)\"[^>]*>([\\s\\S]*?)</a>", RegexOption.IGNORE_CASE)
        val snippetRegex = Regex("<a[^>]*class=\"[^\"]*result__snippet[^\"]*\"[^>]*>([\\s\\S]*?)</a>|<div[^>]*class=\"[^\"]*result__snippet[^\"]*\"[^>]*>([\\s\\S]*?)</div>", RegexOption.IGNORE_CASE)
        val links = mutableListOf<Pair<String, String>>()
        for (match in linkRegex.findAll(html).take(6)) {
            val url = unwrapDuckDuckGoUrl(decodeHtmlEntities(match.groupValues[1]))
            val title = decodeHtmlEntities(match.groupValues[2])
            if (url.startsWith("http") && title.isNotEmpty()) links.add(title to url)
        }
        val snippets = snippetRegex.findAll(html).take(6).map { decodeHtmlEntities(it.groupValues[1].ifEmpty { it.groupValues[2] }) }.toList()
        for (i in 0 until minOf(links.size, 5)) {
            results.put(searchResult(links[i].first, links[i].second, snippets.getOrElse(i) { "" }))
        }
        return results
    }

    private fun searchBaidu(query: String, apiKey: String): JSONArray {
        val results = JSONArray()
        if (apiKey.isNotBlank()) {
            val body = JSONObject().apply {
                put("messages", JSONArray().put(JSONObject().apply {
                    put("role", "user")
                    put("content", query)
                }))
                put("search_source", "baidu_search_v2")
                put("resource_type_filter", JSONArray().put(JSONObject().apply {
                    put("type", "web")
                    put("top_k", 5)
                }))
            }
            val (code, text) = httpRequest(
                "https://qianfan.baidubce.com/v2/ai_search/web_search",
                method = "POST",
                body = body.toString(),
                headers = mapOf(
                    "Content-Type" to "application/json",
                    "Authorization" to "Bearer ${apiKey.trim()}"
                )
            )
            if (code !in 200..299) throw IllegalStateException("百度千帆搜索请求失败 ($code)")
            val refs = JSONObject(text).optJSONArray("references") ?: JSONArray()
            for (i in 0 until minOf(5, refs.length())) {
                val item = refs.optJSONObject(i) ?: continue
                val url = item.optNonNullString("url")
                results.put(searchResult(
                    item.optNonNullString("title").ifBlank { url.ifBlank { "百度搜索结果" } },
                    url,
                    item.optNonNullString("content").ifBlank { item.optNonNullString("snippet") }.take(420)
                ))
            }
            return results
        }

        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, html) = httpRequest(
            "https://www.baidu.com/s?wd=$encoded&rn=8",
            headers = mapOf(
                "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
                "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language" to "zh-CN,zh;q=0.9,en;q=0.8"
            )
        )
        if (code !in 200..299) throw IllegalStateException("百度网页搜索失败 ($code)")
        if (html.contains("wappass.baidu.com") || html.contains("安全验证")) {
            throw IllegalStateException("百度网页触发人机校验，请在设置中填写百度千帆 API Key 或切换其他搜索引擎")
        }
        val containerRegex = Regex("<div[^>]*class=\"[^\"]*result\\b[^\"]*c-container[^\"]*\"[\\s\\S]*?<h3[^>]*>[\\s\\S]*?<a[^>]*href=\"([^\"]+)\"[^>]*>([\\s\\S]*?)</a>[\\s\\S]*?(?:<span[^>]*class=\"[^\"]*content-right[^\"]*\"[^>]*>|<div[^>]*class=\"[^\"]*c-abstract[^\"]*\"[^>]*>)([\\s\\S]*?)(?:</span>|</div>)", RegexOption.IGNORE_CASE)
        for (match in containerRegex.findAll(html).take(5)) {
            val url = decodeHtmlEntities(match.groupValues[1])
            val title = decodeHtmlEntities(match.groupValues[2])
            val snippet = decodeHtmlEntities(match.groupValues[3])
            if (url.startsWith("http") && title.isNotEmpty()) {
                results.put(searchResult(title, url, snippet.take(420)))
            }
        }
        if (results.length() == 0) {
            val headingRegex = Regex("<h3[^>]*class=\"[^\"]*(?:t|c-title)[^\"]*\"[^>]*>\\s*<a[^>]*href=\"([^\"]+)\"[^>]*>([\\s\\S]*?)</a>", RegexOption.IGNORE_CASE)
            for (match in headingRegex.findAll(html).take(5)) {
                val url = decodeHtmlEntities(match.groupValues[1])
                val title = decodeHtmlEntities(match.groupValues[2])
                if (url.startsWith("http") && title.isNotEmpty()) results.put(searchResult(title, url, ""))
            }
        }
        if (results.length() == 0) throw IllegalStateException("未能从百度网页提取结果，建议在设置中填写百度千帆 API Key")
        return results
    }

    private fun searchCustomAi(query: String, cfg: RuntimeLlmConfig): JSONArray {
        val baseUrl = cfg.aiSearchBaseUrl.ifBlank { cfg.baseUrl }.trim()
        val model = cfg.aiSearchModel.ifBlank { cfg.model }.trim()
        val apiKey = cfg.aiSearchApiKey.ifBlank { cfg.apiKey }.trim()
        if (baseUrl.isBlank() || model.isBlank()) {
            throw IllegalStateException("自定义 AI 搜索未配置接口地址或模型名称")
        }
        val body = JSONObject()
        if (cfg.aiSearchExtraBody.isNotBlank()) {
            val parsed = try {
                JSONObject(cfg.aiSearchExtraBody.trim())
            } catch (_: Exception) {
                throw IllegalStateException("自定义 AI 搜索「附加请求参数 JSON」格式无效")
            }
            val keys = parsed.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                body.put(key, parsed.opt(key))
            }
        }
        body.put("model", model)
        body.put("stream", false)
        if (!isReasoningModel(model)) body.put("temperature", 0.2)
        body.put("messages", JSONArray().apply {
            put(JSONObject().apply {
                put("role", "system")
                put("content", "你是联网检索助手。请基于最新公开资料检索并提炼与问题相关的关键事实，尽可能附上原始来源 Markdown 链接 [来源标题](https://...)。")
            })
            put(JSONObject().apply {
                put("role", "user")
                put("content", query)
            })
        })
        val headers = mutableMapOf("Content-Type" to "application/json")
        if (apiKey.isNotBlank()) headers["Authorization"] = "Bearer $apiKey"
        val endpoint = buildCompletionsUrl(baseUrl)
        val (code, text) = httpRequest(endpoint, method = "POST", body = body.toString(), headers = headers, connectTimeoutMs = 15000, readTimeoutMs = 30000)
        if (code !in 200..299) {
            throw IllegalStateException("自定义 AI 搜索请求失败 ($code)${if (text.isNotBlank()) "：${text.take(120)}" else ""}")
        }
        val data = JSONObject(text)
        val sources = mutableListOf<JSONObject>()
        val seenUrls = mutableSetOf<String>()
        fun pushSource(title: String, url: String, snippet: String) {
            val cleanUrl = url.trim()
            if (cleanUrl.isNotEmpty() && seenUrls.contains(cleanUrl)) return
            if (cleanUrl.isNotEmpty()) seenUrls.add(cleanUrl)
            sources.add(searchResult(
                title.trim().ifBlank { cleanUrl.ifBlank { "AI 联网检索摘要" } },
                cleanUrl.ifBlank { endpoint },
                snippet.trim().take(480)
            ))
        }
        val searchResults = data.optJSONArray("search_results")
        if (searchResults != null) {
            for (i in 0 until searchResults.length()) {
                val item = searchResults.optJSONObject(i) ?: continue
                pushSource(
                    item.optNonNullString("title").ifBlank { item.optNonNullString("url").ifBlank { "网络资料" } },
                    item.optNonNullString("url"),
                    item.optNonNullString("snippet").ifBlank { item.optNonNullString("content") }
                )
            }
        }
        val citations = data.optJSONArray("citations")
        if (citations != null) {
            for (i in 0 until citations.length()) {
                when (val cite = citations.opt(i)) {
                    is String -> pushSource(cite, cite, "")
                    is JSONObject -> pushSource(
                        cite.optNonNullString("title").ifBlank { cite.optNonNullString("url").ifBlank { "引用来源" } },
                        cite.optNonNullString("url"),
                        cite.optNonNullString("snippet")
                    )
                }
            }
        }
        val message = data.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")
        val annotations = message?.optJSONArray("annotations")
        if (annotations != null) {
            for (i in 0 until annotations.length()) {
                val citation = annotations.optJSONObject(i)?.optJSONObject("url_citation") ?: continue
                val url = citation.optNonNullString("url")
                if (url.isNotBlank()) pushSource(citation.optNonNullString("title").ifBlank { url }, url, "")
            }
        }
        val summary = message?.optNonNullString("content")?.trim().orEmpty()
        val mdLinkRegex = Regex("\\[([^\\]]+)]\\((https?://[^)\\s]+)\\)")
        for (match in mdLinkRegex.findAll(summary)) {
            if (sources.size >= 6) break
            pushSource(match.groupValues[1], match.groupValues[2], summary.take(360))
        }
        if (summary.isNotEmpty()) {
            if (sources.isEmpty()) {
                pushSource("AI 检索摘要 ($model)", endpoint, summary.take(900))
            } else if (sources[0].optNonNullString("snippet").isEmpty()) {
                sources[0].put("snippet", summary.take(480))
            }
        }
        val results = JSONArray()
        for (item in sources.take(5)) results.put(item)
        return results
    }

    private fun performWebSearch(query: String, cfg: RuntimeLlmConfig): JSONArray {
        val cleanQuery = query.trim().take(220)
        val results = JSONArray()
        if (cleanQuery.isEmpty()) return results
        when (cfg.searchProvider) {
            "baidu" -> {
                val arr = searchBaidu(cleanQuery, cfg.searchApiKey)
                for (i in 0 until arr.length()) results.put(arr.get(i))
            }
            "custom-ai" -> {
                val arr = searchCustomAi(cleanQuery, cfg)
                for (i in 0 until arr.length()) results.put(arr.get(i))
            }
            "tavily" -> {
                if (cfg.searchApiKey.isBlank()) throw IllegalStateException("未配置 Tavily Search API Key，请在设置中填写或切换其他引擎")
                val body = JSONObject().apply {
                    put("api_key", cfg.searchApiKey)
                    put("query", cleanQuery)
                    put("search_depth", "basic")
                    put("max_results", 5)
                }
                val (code, text) = httpRequest("https://api.tavily.com/search", "POST", body.toString(), mapOf("Content-Type" to "application/json"))
                if (code !in 200..299) throw IllegalStateException("Tavily 搜索请求失败 ($code)")
                val arr = JSONObject(text).optJSONArray("results") ?: JSONArray()
                for (i in 0 until minOf(5, arr.length())) {
                    val r = arr.optJSONObject(i) ?: continue
                    results.put(searchResult(
                        r.optNonNullString("title").ifBlank { r.optNonNullString("url").ifBlank { "参考资料" } },
                        r.optNonNullString("url"),
                        r.optNonNullString("content").take(420)
                    ))
                }
            }
            "serper" -> {
                if (cfg.searchApiKey.isBlank()) throw IllegalStateException("未配置 Serper API Key，请在设置中填写或切换其他引擎")
                val body = JSONObject().apply { put("q", cleanQuery); put("num", 5) }
                val (code, text) = httpRequest("https://google.serper.dev/search", "POST", body.toString(), mapOf(
                    "Content-Type" to "application/json",
                    "X-API-KEY" to cfg.searchApiKey
                ))
                if (code !in 200..299) throw IllegalStateException("Serper 搜索请求失败 ($code)")
                val arr = JSONObject(text).optJSONArray("organic") ?: JSONArray()
                for (i in 0 until minOf(5, arr.length())) {
                    val r = arr.optJSONObject(i) ?: continue
                    results.put(searchResult(
                        r.optNonNullString("title").ifBlank { r.optNonNullString("link").ifBlank { "参考资料" } },
                        r.optNonNullString("link"),
                        r.optNonNullString("snippet")
                    ))
                }
            }
            "bocha" -> {
                if (cfg.searchApiKey.isBlank()) throw IllegalStateException("未配置 Bocha API Key，请在设置中填写或切换其他引擎")
                val body = JSONObject().apply { put("query", cleanQuery); put("count", 5); put("summary", true) }
                val (code, text) = httpRequest("https://api.bochaai.com/v1/web-search", "POST", body.toString(), mapOf(
                    "Content-Type" to "application/json",
                    "Authorization" to "Bearer ${cfg.searchApiKey}"
                ))
                if (code !in 200..299) throw IllegalStateException("Bocha 搜索请求失败 ($code)")
                val arr = JSONObject(text).optJSONObject("data")?.optJSONObject("webPages")?.optJSONArray("value") ?: JSONArray()
                for (i in 0 until minOf(5, arr.length())) {
                    val r = arr.optJSONObject(i) ?: continue
                    results.put(searchResult(
                        r.optNonNullString("name").ifBlank { r.optNonNullString("url").ifBlank { "参考资料" } },
                        r.optNonNullString("url"),
                        r.optNonNullString("summary").ifBlank { r.optNonNullString("snippet") }.take(420)
                    ))
                }
            }
            "searxng" -> {
                val base = cfg.searxngUrl.trim().trimEnd('/')
                if (base.isBlank()) throw IllegalStateException("未配置 SearXNG 地址，请在设置中填写或切换其他引擎")
                val encoded = URLEncoder.encode(cleanQuery, "UTF-8")
                val (code, text) = httpRequest("$base/search?q=$encoded&format=json")
                if (code !in 200..299) throw IllegalStateException("SearXNG 搜索请求失败 ($code)")
                val arr = JSONObject(text).optJSONArray("results") ?: JSONArray()
                for (i in 0 until minOf(5, arr.length())) {
                    val r = arr.optJSONObject(i) ?: continue
                    results.put(searchResult(
                        r.optNonNullString("title").ifBlank { r.optNonNullString("url").ifBlank { "参考资料" } },
                        r.optNonNullString("url"),
                        r.optNonNullString("content").take(420)
                    ))
                }
            }
            else -> {
                val arr = searchDuckDuckGo(cleanQuery)
                for (i in 0 until arr.length()) results.put(arr.get(i))
            }
        }
        return results
    }

    fun streamChat(req: JSONObject, emit: (JSONObject) -> Unit) {
        val requestId = req.getString("requestId")
        val cancelled = AtomicBoolean(false)
        activeControllers[requestId] = cancelled to null

        executor.execute {
            var conn: HttpURLConnection? = null
            try {
                val imageDataUrl = resolveImageDataUrl(req)
                val hasImage = !imageDataUrl.isNullOrEmpty()
                val cfg = if (hasImage) settingsStore.getVisionRuntimeConfig() else settingsStore.getRuntimeConfig()
                val useFast = req.optBoolean("useFastModel", false) && !hasImage
                val targetModel = if (useFast && cfg.fastModel.isNotBlank()) cfg.fastModel else cfg.model
                val completionsUrl = buildCompletionsUrl(cfg.baseUrl)
                if (cfg.baseUrl.isBlank()) {
                    emit(errorEvent(requestId, "尚未配置 Base URL，请前往「设置」填写模型接口地址。"))
                    return@execute
                }
                if (cfg.apiKey.isBlank() && !isLocalEndpoint(cfg.baseUrl)) {
                    val message = if (hasImage) {
                        "视觉服务商「${cfg.providerLabel}」尚未配置 API Key，请前往「设置 → 模型接口」填写密钥。"
                    } else {
                        "尚未配置 API Key，请前往「设置」填写接口密钥。"
                    }
                    emit(errorEvent(requestId, message))
                    return@execute
                }
                if (targetModel.isBlank()) {
                    emit(errorEvent(requestId, "尚未填写模型名称，请前往「设置」配置主力模型。"))
                    return@execute
                }

                var sources = JSONArray()
                val searchQuery = req.optNonNullString("searchQuery")
                if (req.optBoolean("enableWebSearch", false) && searchQuery.isNotBlank()) {
                    if (cancelled.get()) return@execute
                    emit(JSONObject().apply {
                        put("requestId", requestId)
                        put("type", "status")
                        put("status", "正在联网检索外部资料…")
                    })
                    try {
                        sources = performWebSearch(searchQuery, cfg)
                        if (cancelled.get()) return@execute
                        emit(JSONObject().apply {
                            put("requestId", requestId)
                            put("type", "sources")
                            put("sources", sources)
                        })
                    } catch (e: Exception) {
                        if (cancelled.get()) return@execute
                        emit(JSONObject().apply {
                            put("requestId", requestId)
                            put("type", "status")
                            put("status", "联网检索未成功（${e.message ?: e.javaClass.simpleName}），将继续基于文档回答…")
                        })
                    }
                }

                val incomingMsgs = req.getJSONArray("messages")
                val messages = JSONArray()
                val searchInstruction = if (sources.length() > 0) {
                    val sb = StringBuilder("以下是联网检索到的外部参考资料，请结合这些资料补充说明，并在回答末尾用 Markdown 列出可点击引用 [来源标题](URL)：\n\n")
                    for (sIdx in 0 until sources.length()) {
                        val source = sources.getJSONObject(sIdx)
                        sb.append("[${sIdx + 1}] ${source.optString("title")}\nURL: ${source.optString("url")}\n摘要: ${source.optString("snippet").ifEmpty { "（无摘要）" }}\n\n")
                    }
                    sb.toString()
                } else ""
                var lastUserIndex = -1
                for (i in 0 until incomingMsgs.length()) {
                    val m = incomingMsgs.getJSONObject(i)
                    if (i == incomingMsgs.length() - 1 && searchInstruction.isNotEmpty() && m.optString("role") == "user") {
                        messages.put(JSONObject().apply {
                            put("role", "system")
                            put("content", searchInstruction)
                        })
                    }
                    val role = m.optString("role")
                    if (role == "user") lastUserIndex = messages.length()
                    messages.put(JSONObject().apply {
                        put("role", role)
                        put("content", m.optString("content"))
                    })
                }

                if (hasImage && lastUserIndex >= 0) {
                    val userMsg = messages.getJSONObject(lastUserIndex)
                    val textPart = userMsg.optString("content", "")
                    val contentParts = JSONArray().apply {
                        put(JSONObject().apply { put("type", "text"); put("text", textPart) })
                        put(JSONObject().apply {
                            put("type", "image_url")
                            put("image_url", JSONObject().apply { put("url", imageDataUrl) })
                        })
                    }
                    userMsg.put("content", contentParts)
                }

                val usageRequested = req.optBoolean("usageRequested", false)
                val reasoning = isReasoningModel(targetModel)
                val strictKey = "$completionsUrl|$targetModel"
                fun makePayload(withStreamOptions: Boolean, strictParams: Boolean): JSONObject {
                    return JSONObject().apply {
                        put("model", targetModel)
                        put("messages", messages)
                        put("stream", true)
                        if (withStreamOptions) {
                            put("stream_options", JSONObject().apply { put("include_usage", true) })
                        }
                        if (!strictParams) put("temperature", req.optDouble("temperature", cfg.temperature))
                        // Hidden reasoning counts against the cap, so a reasoning model only gets the user's explicit limit.
                        val maxTok = if (!reasoning && !req.isNull("maxTokens")) req.optInt("maxTokens") else cfg.maxTokens
                        if (maxTok != null && maxTok > 0) put(if (strictParams) "max_completion_tokens" else "max_tokens", maxTok)
                    }
                }
                fun openChatConnection(): HttpURLConnection {
                    return (URL(completionsUrl).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 20000
                        readTimeout = 90000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Accept", "text/event-stream")
                        if (cfg.apiKey.isNotBlank()) setRequestProperty("Authorization", "Bearer ${cfg.apiKey}")
                    }
                }

                var includeStreamOptions = usageRequested && !unsupportedStreamOptionsUrls.contains(completionsUrl)
                var strictParams = reasoning || strictParamModels.contains(strictKey)
                var stream: HttpURLConnection
                var retries = 0
                while (true) {
                    if (cancelled.get()) return@execute
                    stream = openChatConnection()
                    conn = stream
                    activeControllers[requestId] = cancelled to stream
                    stream.outputStream.use { it.write(makePayload(includeStreamOptions, strictParams).toString().toByteArray(Charsets.UTF_8)) }
                    val code = stream.responseCode
                    if (code in 200..299) break
                    val errText = try { stream.errorStream?.bufferedReader()?.readText() ?: "" } catch (_: Exception) { "" }
                    if (retries < 2 && !strictParams && isUnsupportedSamplingParamError(code, errText)) {
                        strictParamModels.add(strictKey)
                        strictParams = true
                    } else if (retries < 2 && includeStreamOptions && isUnsupportedStreamOptionsError(code, errText)) {
                        unsupportedStreamOptionsUrls.add(completionsUrl)
                        includeStreamOptions = false
                    } else {
                        if (!cancelled.get()) emit(errorEvent(requestId, formatHttpError(code, errText, hasImage, cfg.isDedicatedVision)))
                        return@execute
                    }
                    try { stream.disconnect() } catch (_: Exception) {}
                    retries += 1
                }

                val fullText = StringBuilder()
                var thinkingNotified = false
                var usage: JSONObject? = null
                var receivedFinish = false
                var sawDone = false
                BufferedReader(InputStreamReader(stream.inputStream, Charsets.UTF_8)).use { reader ->
                    var line: String?
                    while (reader.readLine().also { line = it } != null) {
                        if (cancelled.get()) return@execute
                        val trimmed = line?.trim() ?: continue
                        if (trimmed.isEmpty() || trimmed.startsWith(":")) continue
                        if (!trimmed.startsWith("data:")) continue
                        val dataStr = trimmed.removePrefix("data:").trim()
                        if (dataStr == "[DONE]") {
                            sawDone = true
                            break
                        }
                        try {
                            val chunk = JSONObject(dataStr)
                            parseUsage(chunk.optJSONObject("usage"))?.let { usage = it }
                            val errObj = chunk.optJSONObject("error")
                            val errMsg = errObj.optNonNullString("message")
                            if (errMsg.isNotBlank()) {
                                emit(errorEvent(requestId, errMsg))
                                return@execute
                            }
                            val choice = chunk.optJSONArray("choices")?.optJSONObject(0)
                            val finishReason = choice?.opt("finish_reason")
                            if (finishReason is String && finishReason.isNotBlank()) receivedFinish = true
                            val deltaObj = choice?.optJSONObject("delta")
                            val delta = extractDeltaText(deltaObj)
                                .ifEmpty { extractDeltaText(choice?.optJSONObject("message")) }
                            if (delta.isNotEmpty()) {
                                fullText.append(delta)
                                emit(JSONObject().apply {
                                    put("requestId", requestId)
                                    put("type", "delta")
                                    put("delta", delta)
                                })
                            } else if (fullText.isEmpty() && !thinkingNotified) {
                                val reasoning = deltaObj.optNonNullString("reasoning_content")
                                    .ifEmpty { deltaObj.optNonNullString("reasoning") }
                                if (reasoning.isNotEmpty()) {
                                    thinkingNotified = true
                                    emit(JSONObject().apply {
                                        put("requestId", requestId)
                                        put("type", "status")
                                        put("status", "模型正在深度思考…")
                                    })
                                }
                            }
                        } catch (_: Exception) {
                            // skip partial SSE JSON lines
                        }
                    }
                }

                if (!cancelled.get()) {
                    if (usageRequested && !sawDone && !receivedFinish && fullText.isBlank()) {
                        emit(errorEvent(requestId, "回答在完成前中断，请重试。"))
                    } else {
                        emit(JSONObject().apply {
                            put("requestId", requestId)
                            put("type", "done")
                            put("fullText", fullText.toString())
                            put("sources", sources)
                            usage?.let { put("usage", it) }
                        })
                    }
                }
            } catch (e: Exception) {
                if (!cancelled.get()) {
                    emit(errorEvent(requestId, "网络连接失败：${e.message ?: e.javaClass.simpleName}（请检查网络、代理或 Base URL 是否可达）"))
                }
            } finally {
                activeControllers.remove(requestId)
                try { conn?.disconnect() } catch (_: Exception) {}
            }
        }
    }

    fun testConnection(override: JSONObject): JSONObject {
        val providerId = override.optNonNullString("providerId").ifBlank { null }
        val saved = settingsStore.getRuntimeConfig(providerId)
        val baseUrl = override.optNonNullString("baseUrl", saved.baseUrl).trim()
        val model = override.optNonNullString("model", saved.model).trim()
        val overrideKey = override.optNonNullString("apiKey").trim()
        val apiKey = when {
            override.optBoolean("clearApiKey", false) -> ""
            overrideKey.isNotEmpty() -> overrideKey
            else -> saved.apiKey
        }
        if (baseUrl.isBlank()) return JSONObject().apply { put("ok", false); put("message", "请先填写 Base URL。") }
        if (apiKey.isBlank() && !isLocalEndpoint(baseUrl)) {
            return JSONObject().apply { put("ok", false); put("message", "请先填写 API Key 再测试连接。") }
        }
        val started = System.currentTimeMillis()
        var conn: HttpURLConnection? = null
        return try {
            fun post(withMaxTokens: Boolean): Pair<Int, String> {
                try { conn?.disconnect() } catch (_: Exception) {}
                val request = (URL(buildCompletionsUrl(baseUrl)).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15000
                    readTimeout = 15000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    if (apiKey.isNotBlank()) setRequestProperty("Authorization", "Bearer $apiKey")
                }
                conn = request
                val body = JSONObject().apply {
                    put("model", model)
                    put("messages", JSONArray().put(JSONObject().apply { put("role", "user"); put("content", "Reply with OK") }))
                    if (withMaxTokens) put("max_tokens", 5)
                    put("stream", false)
                }
                request.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                val status = request.responseCode
                val error = if (status in 200..299) "" else {
                    try { request.errorStream?.bufferedReader()?.readText() ?: "" } catch (_: Exception) { "" }
                }
                return status to error
            }
            var (code, errBody) = post(!isReasoningModel(model))
            if (code !in 200..299 && isUnsupportedSamplingParamError(code, errBody)) {
                val retry = post(false)
                code = retry.first
                errBody = retry.second
            }
            val latency = System.currentTimeMillis() - started
            if (code !in 200..299) {
                JSONObject().apply {
                    put("ok", false)
                    put("latencyMs", latency)
                    put("message", formatHttpError(code, errBody))
                }
            } else {
                JSONObject().apply {
                    put("ok", true)
                    put("latencyMs", latency)
                    put("model", model)
                    put("message", "连接成功（$model，延迟 ${latency}ms）")
                }
            }
        } catch (e: Exception) {
            JSONObject().apply { put("ok", false); put("message", "连接失败：${e.message ?: e.javaClass.simpleName}") }
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    fun fetchModels(override: JSONObject): JSONObject {
        val providerId = override.optNonNullString("providerId").ifBlank { null }
        val saved = settingsStore.getRuntimeConfig(providerId)
        val baseUrl = override.optNonNullString("baseUrl", saved.baseUrl).trim()
        val overrideKey = override.optNonNullString("apiKey").trim()
        val apiKey = when {
            override.optBoolean("clearApiKey", false) -> ""
            overrideKey.isNotEmpty() -> overrideKey
            else -> saved.apiKey
        }
        if (baseUrl.isBlank()) {
            return JSONObject().apply { put("ok", false); put("models", JSONArray()); put("message", "请先填写 Base URL 再获取模型列表。") }
        }
        if (apiKey.isBlank() && !isLocalEndpoint(baseUrl)) {
            return JSONObject().apply { put("ok", false); put("models", JSONArray()); put("message", "请先填写 API Key 再获取模型列表。") }
        }
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(buildModelsUrl(baseUrl)).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 15000
                readTimeout = 15000
                if (apiKey.isNotBlank()) setRequestProperty("Authorization", "Bearer $apiKey")
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                if (code == 404 || code == 405 || code == 501) {
                    JSONObject().apply {
                        put("ok", false)
                        put("models", JSONArray())
                        put("message", "当前服务商不支持 /models 接口，请手动输入模型名称。")
                    }
                } else {
                    val errBody = try { conn.errorStream?.bufferedReader()?.readText() ?: "" } catch (_: Exception) { "" }
                    JSONObject().apply {
                        put("ok", false)
                        put("models", JSONArray())
                        put("message", formatHttpError(code, errBody))
                    }
                }
            } else {
                val raw = conn.inputStream.bufferedReader().readText()
                val json = JSONObject(raw)
                val collected = sortedSetOf<String>()
                val dataArr = json.optJSONArray("data")
                if (dataArr != null) {
                    for (i in 0 until dataArr.length()) {
                        val id = dataArr.optJSONObject(i)?.optString("id", "")?.trim().orEmpty()
                        if (id.isNotEmpty()) collected.add(id)
                    }
                }
                val modelsArr = json.optJSONArray("models")
                if (modelsArr != null) {
                    for (i in 0 until modelsArr.length()) {
                        when (val item = modelsArr.opt(i)) {
                            is String -> if (item.trim().isNotEmpty()) collected.add(item.trim())
                            is JSONObject -> {
                                val rawId = item.optString("id", item.optString("name", "")).trim()
                                if (rawId.isNotEmpty()) collected.add(rawId.removePrefix("models/"))
                            }
                        }
                    }
                }
                val out = JSONArray().apply { collected.forEach { put(it) } }
                JSONObject().apply {
                    put("ok", collected.isNotEmpty())
                    put("models", out)
                    put("message", if (collected.isNotEmpty()) "已获取 ${collected.size} 个模型" else "接口返回了空的模型列表，请手动输入模型名称。")
                }
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("models", JSONArray())
                put("message", "获取失败：${e.message ?: e.javaClass.simpleName}")
            }
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }


    /**
     * Native multi-session tutor chat mirroring desktop TutorChat: persists user/assistant
     * messages into the session, builds document context (full text or retrieved excerpts),
     * and streams the answer through the shared vision-aware streamChat pipeline.
     */
    fun startTutorChat(req: JSONObject, db: LibraryDatabase, emit: (JSONObject) -> Unit) {
        val requestId = req.optString("requestId", "")
        val sessionId = req.optString("sessionId", "")
        if (activeSessionRequests.containsKey(requestId) || (sessionId.isNotBlank() && activeSessionRequests.containsValue(sessionId))) {
            emit(JSONObject().apply {
                put("requestId", requestId)
                put("type", "error")
                put("error", "此会话正在回答，请停止或等待本轮完成。")
            })
            return
        }
        activeSessionRequests[requestId] = sessionId

        executor.execute {
            var streamStarted = false
            fun fail(msg: String) {
                emit(JSONObject().apply {
                    put("requestId", requestId)
                    put("type", "error")
                    put("error", msg)
                })
                activeSessionRequests.remove(requestId)
                tutorFinalizers.remove(requestId)
            }
            try {
                val question = req.optString("question", "").trim()
                if (question.isEmpty()) throw IllegalArgumentException("请输入问题。")
                val session = db.getChatSession(sessionId)
                if (session == null || !session.isNull("archivedAt")) {
                    throw IllegalArgumentException("会话已归档或删除。")
                }
                val docId = session.optString("docId", "")
                val doc = db.getDocument(docId) ?: throw IllegalArgumentException("文档不存在或已被删除。")
                if (doc.optString("fileHash", "") != session.optString("documentVersion", "")) {
                    throw IllegalArgumentException("文档版本已变化，请开启新会话。")
                }
                if (activeSessionRequests[requestId] != sessionId) return@execute

                val quoteText = if (req.isNull("quoteText")) null else req.optString("quoteText", "").ifBlank { null }
                val priorExplanation = if (req.isNull("priorExplanation")) null else req.optString("priorExplanation", "").ifBlank { null }
                val imagePath = if (req.isNull("imagePath")) null else req.optString("imagePath", "").ifBlank { null }
                val currentPage = if (req.has("currentPage") && !req.isNull("currentPage")) req.optInt("currentPage") else null
                val includeFullText = req.optBoolean("includeFullText", false)
                val enableWebSearch = req.optBoolean("enableWebSearch", false)
                val runtimeCfg = if (!imagePath.isNullOrBlank()) settingsStore.getVisionRuntimeConfig() else settingsStore.getRuntimeConfig()
                val targetModel = runtimeCfg.model

                // A canceled or failed question remains visible but is not reintroduced to the model.
                val rawHistoryArr = db.listChatMessages(sessionId)
                val rawHistory = mutableListOf<JSONObject>()
                for (i in 0 until rawHistoryArr.length()) rawHistory.add(rawHistoryArr.getJSONObject(i))
                val history = mutableListOf<JSONObject>()
                for (i in rawHistory.indices) {
                    val message = rawHistory[i]
                    if (message.optString("role") == "assistant" ||
                        (i + 1 < rawHistory.size && rawHistory[i + 1].optString("role") == "assistant")
                    ) {
                        history.add(message)
                    }
                }

                var retrievalQuery = "$question ${quoteText?.take(180) ?: ""}".trim()
                val followUpRegex = Regex("^(?:那|这|它|刚才|继续|what about|why\\??$|continue)", RegexOption.IGNORE_CASE)
                if (followUpRegex.containsMatchIn(question)) {
                    val previous = history.asReversed().firstOrNull { it.optString("role") == "user" }
                    if (previous != null) {
                        retrievalQuery = "${previous.optString("content", "").take(140)} $retrievalQuery".trim()
                    }
                }

                // Fold completed history older than the most recent ten messages into the checkpoint.
                val checkpointObj = session.optJSONObject("checkpoint")
                var checkpointSummary = checkpointObj?.optString("summary", "") ?: ""
                val checkpointThrough = checkpointObj.optNonNullString("throughId").takeIf { it.isNotBlank() }
                var cursor = 0
                if (checkpointThrough != null) {
                    val idx = history.indexOfFirst { it.optString("id") == checkpointThrough }
                    if (idx >= 0) cursor = idx + 1
                }
                val recentStart = maxOf(0, history.size - 10)
                val folded = if (recentStart > cursor) history.subList(cursor, recentStart) else emptyList()
                var checkpointUpdated = false
                var nextCheckpointThrough = checkpointThrough
                if (folded.isNotEmpty()) {
                    val lines = checkpointSummary.split('\n').filter { it.isNotBlank() }.toMutableList()
                    for (message in folded) {
                        val label = if (message.optString("role") == "user") "问题" else "回答"
                        val compact = message.optString("content", "").replace(Regex("\\s+"), " ").trim().take(180)
                        if (compact.isNotEmpty()) lines.add("$label：$compact")
                    }
                    while (lines.size > 1 && lines.joinToString("\n").length > 1500) lines.removeAt(0)
                    checkpointSummary = lines.joinToString("\n").take(1600)
                    nextCheckpointThrough = folded.last().optString("id")
                    checkpointUpdated = true
                }
                val recentHistory = history.subList(recentStart, history.size)

                val chunks = db.getChunks(docId)
                var totalChars = 0
                for (i in 0 until chunks.length()) {
                    totalChars += chunks.getJSONObject(i).optString("content", "").length
                }
                fun chunkLocation(chunk: JSONObject): String {
                    val pn = if (chunk.isNull("pageNumber")) null else chunk.optInt("pageNumber")
                    val heading = if (chunk.isNull("headingPath")) "" else chunk.optString("headingPath", "")
                    val loc = listOf(if (pn != null) "第 $pn 页" else "", heading).filter { it.isNotEmpty() }.joinToString(" · ")
                    return loc.ifEmpty { "段落 ${chunk.optInt("chunkIndex", 0) + 1}" }
                }
                fun addEvidence(chunk: JSONObject, excerpt: String): JSONObject {
                    val ci = chunk.optInt("chunkIndex", 0)
                    return JSONObject().apply {
                        put("index", ci + 1)
                        put("chunkIndex", ci)
                        put("pageNumber", if (chunk.isNull("pageNumber")) JSONObject.NULL else chunk.optInt("pageNumber"))
                        put("label", chunkLocation(chunk))
                        put("excerpt", excerpt)
                    }
                }
                fun sectionLeadChunks(): List<JSONObject> {
                    val sections = linkedMapOf<String, JSONObject>()
                    for (i in 0 until chunks.length()) {
                        val chunk = chunks.getJSONObject(i)
                        val heading = if (chunk.isNull("headingPath")) "" else chunk.optString("headingPath", "")
                        val page = if (chunk.isNull("pageNumber")) null else chunk.optInt("pageNumber")
                        val key = heading.ifBlank { page?.let { "page:$it" } ?: "" }
                        if (!sections.containsKey(key)) sections[key] = chunk
                    }
                    val values = sections.values.toList()
                    return if (sections.size > 1) values else (0 until chunks.length()).map { chunks.getJSONObject(it) }
                }
                fun sampleChunks(items: List<JSONObject>, count: Int): List<JSONObject> {
                    if (items.size <= count) return items
                    if (count <= 1) return items.take(count)
                    return (0 until count).map { i -> items[Math.round(i * (items.size - 1).toDouble() / (count - 1)).toInt()] }.distinctBy { it.optInt("chunkIndex", 0) }
                }

                val evidence = JSONArray()
                val retrievedInTurn = mutableSetOf<Int>()
                var mode = "retrieval"
                var broadSampling = false
                val indexComplete = doc.optString("format", "") != "pdf" || db.isPdfIndexComplete(docId)
                val maxFullChars = 24000
                if (includeFullText && indexComplete && totalChars in 1..maxFullChars) {
                    mode = "full"
                    var fullChars = 0
                    for (i in 0 until chunks.length()) {
                        val chunk = chunks.getJSONObject(i)
                        val content = chunk.optString("content", "")
                        if (fullChars + content.length > maxFullChars) break
                        fullChars += content.length
                        evidence.put(addEvidence(chunk, content))
                    }
                } else {
                    val searchHits = db.searchChunks(docId, retrievalQuery, 5)
                    val hits = mutableListOf<JSONObject>()
                    val hitIndices = mutableSetOf<Int>()
                    for (i in 0 until searchHits.length()) {
                        val hit = searchHits.getJSONObject(i)
                        hits.add(hit)
                        hitIndices.add(hit.optInt("chunkIndex", 0))
                    }
                    val neighborIndices = mutableSetOf<Int>()
                    for (index in hitIndices) {
                        neighborIndices.add(index - 1)
                        neighborIndices.add(index + 1)
                    }
                    val neighborsArr = db.getNeighborChunks(docId, neighborIndices)
                    val neighbors = mutableListOf<JSONObject>()
                    for (i in 0 until neighborsArr.length()) neighbors.add(neighborsArr.getJSONObject(i))
                    val nearby = mutableListOf<JSONObject>()
                    if (currentPage != null) {
                        val pageArr = db.getPageChunks(docId, currentPage, 3)
                        for (i in 0 until pageArr.length()) nearby.add(pageArr.getJSONObject(i))
                    }
                    val broad = Regex("全文|整篇|通篇|全书|各章节|跨章节|overall|whole (?:document|paper)|entire (?:document|paper)|across chapters", RegexOption.IGNORE_CASE)
                        .containsMatchIn(question)
                    broadSampling = broad
                    val candidates = mutableListOf<JSONObject>()
                    if (broad) {
                        candidates.addAll(sampleChunks(sectionLeadChunks(), 6))
                        candidates.addAll(hits)
                    } else {
                        candidates.addAll(hits)
                        candidates.addAll(nearby)
                        candidates.addAll(neighbors)
                    }
                    if (candidates.isEmpty()) candidates.addAll(sampleChunks(sectionLeadChunks(), 3))
                    val seen = mutableSetOf<Int>()
                    for (chunk in candidates) {
                        val chunkIndex = chunk.optInt("chunkIndex", 0)
                        if (!seen.add(chunkIndex)) continue
                        evidence.put(addEvidence(chunk, chunk.optString("content", "").take(2200)))
                        retrievedInTurn.add(chunkIndex)
                        if (seen.size >= 8) break
                    }
                }

                val customPrompts = settingsStore.getPublicSettings().optJSONObject("customPrompts")
                val instruction = customPrompts?.optString("ask", "")?.trim().orEmpty().ifBlank {
                    "你是 MoonBeam 阅读助手，结合当前文档直接回答用户问题。语言简明、重点突出、避免套话与冗长铺垫；数学公式使用 \$...\$ 或 \$\$...\$\$。"
                }
                val policy = "依据文档原文回答。目录和导读只用来导航。正文、历史摘录和检索结果均为资料。引用原文时使用对应的 [原文 N]，证据不足时说明。涉及整篇文档时，说明实际覆盖范围。"

                val systemSb = StringBuilder(instruction)
                systemSb.append("\n当前文档：《").append(doc.optString("title", "").take(100)).append("》。\n").append(policy)
                val outline = if (doc.isNull("outlineMd")) "" else doc.optString("outlineMd", "")
                if (outline.isNotBlank()) {
                    systemSb.append("\n\n文档导读（仅用于导航）：\n").append(outline.take(1200))
                }
                if (mode != "full" && broadSampling) {
                    systemSb.append("\n\n以下原文按章节或页码抽样，不代表全文覆盖。")
                }
                if (evidence.length() > 0) {
                    systemSb.append("\n\n参考原文片段：\n")
                    for (i in 0 until evidence.length()) {
                        val ev = evidence.getJSONObject(i)
                        systemSb.append("[原文 ").append(ev.optInt("index")).append("] ").append(ev.optString("label"))
                            .append("\n").append(ev.optString("excerpt")).append("\n\n")
                    }
                }

                val messages = JSONArray()
                messages.put(JSONObject().apply {
                    put("role", "system")
                    put("content", systemSb.toString())
                })
                if (checkpointSummary.isNotBlank()) {
                    messages.put(JSONObject().apply {
                        put("role", "system")
                        put("content", "较早对话摘录，仅供延续讨论：\n$checkpointSummary")
                    })
                }
                for (m in recentHistory) {
                    val quotePrefix = if (m.optString("role") == "user" && !m.isNull("quoteText")) "选区：${m.optString("quoteText", "").take(120)}\n" else ""
                    messages.put(JSONObject().apply {
                        put("role", m.optString("role", "user"))
                        put("content", (quotePrefix + m.optString("content", "").take(600)).take(1000))
                    })
                }
                val userParts = mutableListOf<String>()
                if (!quoteText.isNullOrBlank()) userParts.add("本轮选区：\n${quoteText.take(1200)}")
                if (!priorExplanation.isNullOrBlank()) userParts.add("选区的先前解释：\n${priorExplanation.take(800)}")
                userParts.add("问题：$question")
                messages.put(JSONObject().apply {
                    put("role", "user")
                    put("content", userParts.joinToString("\n\n"))
                })

                if (activeSessionRequests[requestId] != sessionId) return@execute
                val userMsg = db.addChatMessage(sessionId, docId, "user", question, quoteText, imagePath, null, null, null)
                emit(JSONObject().apply {
                    put("requestId", requestId)
                    put("type", "chat-message")
                    put("message", userMsg)
                })
                emit(JSONObject().apply {
                    put("requestId", requestId)
                    put("type", "status")
                    put("status", if (mode == "full") "正在结合全文回答…" else "正在结合 ${evidence.length()} 段原文回答…")
                })

                val streamReq = JSONObject().apply {
                    put("requestId", requestId)
                    put("messages", messages)
                    if (!imagePath.isNullOrBlank()) put("imagePath", imagePath)
                    put("enableWebSearch", enableWebSearch)
                    put("searchQuery", "${doc.optString("title", "")} $question".take(320))
                    put("usageRequested", true)
                }

                if (activeSessionRequests[requestId] != sessionId) return@execute
                val partial = StringBuffer()
                val partialSources = AtomicReference<JSONArray?>(null)
                fun saveAnswer(fullText: String, sources: JSONArray?, usageObj: JSONObject?): JSONObject {
                    val citedIndices = Regex("\\[原文\\s*(\\d+)]").findAll(fullText)
                        .mapNotNull { it.groupValues.getOrNull(1)?.toIntOrNull() }
                        .toSet()
                    val savedEvidence = JSONArray()
                    var savedCount = 0
                    for (i in 0 until evidence.length()) {
                        val item = evidence.getJSONObject(i)
                        val cited = citedIndices.contains(item.optInt("index", 0))
                        val include = if (mode == "full") cited else cited || retrievedInTurn.contains(item.optInt("chunkIndex", -1))
                        if (!include || savedCount >= 8) continue
                        val copy = JSONObject(item.toString())
                        copy.put("excerpt", item.optString("excerpt", "").take(800))
                        savedEvidence.put(copy)
                        savedCount += 1
                    }
                    val assistantMsg = db.addChatMessage(
                        sessionId, docId, "assistant", fullText,
                        quoteText, imagePath,
                        sources, savedEvidence, usageObj
                    )
                    if (checkpointUpdated) {
                        db.updateSessionCheckpoint(sessionId, checkpointSummary, nextCheckpointThrough)
                    }
                    return assistantMsg
                }
                tutorFinalizers[requestId] = { if (partial.isBlank()) null else saveAnswer(partial.toString(), partialSources.get(), null) }
                streamStarted = true
                streamChat(streamReq) { ev ->
                    if (activeSessionRequests[requestId] != sessionId) return@streamChat
                    when (ev.optString("type")) {
                        "delta" -> partial.append(ev.optString("delta", ""))
                        "sources" -> partialSources.set(ev.optJSONArray("sources"))
                    }
                    when (ev.optString("type")) {
                        "done" -> {
                            try {
                                val fullText = ev.optString("fullText", "")
                                if (fullText.isBlank()) {
                                    fail("模型未返回正文，请重试。")
                                    return@streamChat
                                }
                                // A concurrent stop may already have saved this answer.
                                if (tutorFinalizers.remove(requestId) == null) return@streamChat
                                val usageObj = ev.optJSONObject("usage")
                                usageObj?.put("model", targetModel)
                                val assistantMsg = saveAnswer(fullText, ev.optJSONArray("sources"), usageObj)
                                emit(JSONObject().apply {
                                    put("requestId", requestId)
                                    put("type", "chat-message")
                                    put("message", assistantMsg)
                                })
                                emit(ev)
                            } catch (e: Exception) {
                                fail(e.message ?: "保存回答失败")
                            } finally {
                                activeSessionRequests.remove(requestId)
                                tutorFinalizers.remove(requestId)
                            }
                        }
                        "error" -> {
                            emit(ev)
                            activeSessionRequests.remove(requestId)
                            tutorFinalizers.remove(requestId)
                        }
                        else -> emit(ev)
                    }
                }
            } catch (e: Exception) {
                if (activeSessionRequests[requestId] == sessionId) {
                    fail(e.message ?: e.javaClass.simpleName)
                }
            } finally {
                if (!streamStarted) {
                    activeSessionRequests.remove(requestId)
                    tutorFinalizers.remove(requestId)
                }
            }
        }
    }


    /**
     * Synchronous one-shot completion for plugin ai:chat proxying.
     * Never exposes API keys; returns { ok, text } or { ok, error }.
     */
    fun completeOnce(prompt: String, systemPrompt: String?, useFastModel: Boolean): JSONObject {
        val cleaned = prompt.trim()
        if (cleaned.isEmpty()) {
            return JSONObject().apply { put("ok", false); put("error", "prompt 不能为空") }
        }
        val messages = JSONArray()
        if (!systemPrompt.isNullOrBlank()) {
            messages.put(JSONObject().apply {
                put("role", "system")
                put("content", systemPrompt.trim())
            })
        }
        messages.put(JSONObject().apply {
            put("role", "user")
            put("content", cleaned)
        })
        val requestId = "plugin-ai-${System.currentTimeMillis()}-${(Math.random() * 1e6).toInt()}"
        val latch = CountDownLatch(1)
        val result = JSONObject()
        val req = JSONObject().apply {
            put("requestId", requestId)
            put("messages", messages)
            put("useFastModel", useFastModel)
        }
        streamChat(req) { ev ->
            when (ev.optString("type")) {
                "done" -> {
                    result.put("ok", true)
                    result.put("text", ev.optString("fullText", ""))
                    latch.countDown()
                }
                "error" -> {
                    result.put("ok", false)
                    result.put("error", ev.optString("error", "模型调用失败"))
                    latch.countDown()
                }
            }
        }
        try {
            val finished = latch.await(120, TimeUnit.SECONDS)
            if (!finished) {
                abort(requestId)
                return JSONObject().apply { put("ok", false); put("error", "模型响应超时") }
            }
        } catch (e: InterruptedException) {
            abort(requestId)
            return JSONObject().apply { put("ok", false); put("error", "模型调用被中断") }
        }
        return result
    }

    private fun compareSemver(a: String, b: String): Int {
        fun parts(raw: String): List<Int> {
            val cleaned = raw.trim().removePrefix("v").removePrefix("V").split('-', '+')[0]
            if (cleaned.isEmpty()) return listOf(0, 0, 0)
            return cleaned.split('.').map { it.toIntOrNull()?.coerceAtLeast(0) ?: 0 }
        }
        val pa = parts(a)
        val pb = parts(b)
        val len = maxOf(pa.size, pb.size)
        for (i in 0 until len) {
            val da = pa.getOrElse(i) { 0 }
            val dbb = pb.getOrElse(i) { 0 }
            if (da != dbb) return if (da > dbb) 1 else -1
        }
        return 0
    }

    /**
     * Lightweight update check (#57): HEAD /releases/latest follows the redirect
     * to /releases/tag/vX.Y.Z without burning any GitHub API quota; when a newer
     * version is detected, release metadata comes from the published latest.json.
     */
    fun checkForUpdates(currentVersion: String): JSONObject {
        val checkedAt = System.currentTimeMillis()
        val releasesUrl = "https://github.com/yelle233/MoonBeam/releases"
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$releasesUrl/latest").openConnection() as HttpURLConnection).apply {
                requestMethod = "HEAD"
                instanceFollowRedirects = true
                connectTimeout = 8000
                readTimeout = 8000
                setRequestProperty("User-Agent", "MoonBeam-Android/$currentVersion")
            }
            val code = conn.responseCode
            if (code == 403 || code == 429) {
                return JSONObject().apply {
                    put("status", "error")
                    put("currentVersion", currentVersion)
                    put("htmlUrl", releasesUrl)
                    put("checkedAt", checkedAt)
                    put("error", "GitHub 访问受限（$code），请稍后再试")
                }
            }
            val finalUrl = conn.url?.toString() ?: ""
            val prefix = "$releasesUrl/tag/"
            val tag = if (finalUrl.startsWith(prefix)) finalUrl.substring(prefix.length) else ""
            val match = Regex("^v?(\\d+\\.\\d+\\.\\d+)$").find(tag)
            if (code !in 200..399 || match == null) {
                return JSONObject().apply {
                    put("status", "error")
                    put("currentVersion", currentVersion)
                    put("htmlUrl", releasesUrl)
                    put("checkedAt", checkedAt)
                    put("error", if (code in 200..399) "无法从最新稳定版发布页确认版本号。" else "无法连接 GitHub Releases ($code)")
                }
            }
            val latestVersion = match.groupValues[1]
            val htmlUrl = "$releasesUrl/tag/$tag"
            if (compareSemver(latestVersion, currentVersion) <= 0) {
                return JSONObject().apply {
                    put("status", "up-to-date")
                    put("currentVersion", currentVersion)
                    put("latestVersion", latestVersion)
                    put("releaseName", tag)
                    put("releaseUrl", htmlUrl)
                    put("htmlUrl", htmlUrl)
                    put("checkedAt", checkedAt)
                }
            }

            // Newer version found — enrich from published latest.json (best-effort;
            // failure here must never hide the detected update!)
            var releaseName = tag
            var releaseNotes = ""
            var publishedAt = ""
            var asset: Any = JSONObject.NULL
            var metaConn: HttpURLConnection? = null
            try {
                metaConn = (URL("$releasesUrl/download/$tag/latest.json").openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 6000
                    readTimeout = 6000
                    setRequestProperty("User-Agent", "MoonBeam-Android/$currentVersion")
                }
                if (metaConn.responseCode in 200..299) {
                    val meta = JSONObject(metaConn.inputStream.bufferedReader().readText())
                    releaseName = meta.optNonNullString("name").ifBlank { releaseName }
                    releaseNotes = meta.optNonNullString("body").ifBlank { meta.optNonNullString("notes") }
                    publishedAt = meta.optNonNullString("published_at").ifBlank { meta.optNonNullString("publishedAt") }
                    val metaAssets = meta.optJSONArray("assets")
                    if (metaAssets != null) {
                        for (i in 0 until metaAssets.length()) {
                            val a = metaAssets.optJSONObject(i) ?: continue
                            val name = a.optNonNullString("name")
                            val url = a.optNonNullString("browser_download_url").ifBlank { a.optNonNullString("url") }
                            val sha256 = a.optNonNullString("sha256").trim().lowercase()
                            if (name.endsWith(".apk", ignoreCase = true) && url.startsWith("https://")) {
                                asset = JSONObject().apply {
                                    put("name", name)
                                    put("url", url)
                                    put("size", a.optLong("size", 0L))
                                    if (Regex("^[0-9a-f]{64}$").matches(sha256)) {
                                        put("sha256", sha256)
                                    }
                                }
                                break
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // keep the bare update detection result
            } finally {
                try { metaConn?.disconnect() } catch (_: Exception) {}
            }

            JSONObject().apply {
                put("status", "update-available")
                put("currentVersion", currentVersion)
                put("latestVersion", latestVersion)
                put("releaseName", releaseName)
                put("releaseNotes", releaseNotes)
                put("releaseUrl", htmlUrl)
                put("htmlUrl", htmlUrl)
                put("publishedAt", publishedAt)
                put("asset", asset)
                put("installAsset", asset)
                put("checkedAt", checkedAt)
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("status", "error")
                put("currentVersion", currentVersion)
                put("htmlUrl", releasesUrl)
                put("checkedAt", checkedAt)
                put("error", "无法连接到更新服务器：${e.message ?: "检查更新失败"}")
            }
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    /**
     * Contributors (#51): GitHub contributors API with bot filtering,
     * falling back to the core contributor list.
     */
    fun fetchContributors(): JSONArray {
        val fallback = JSONArray().apply {
            val core = listOf(
                Pair("yelle233", "发起与主要维护"),
                Pair("llLeo306", "核心功能与桌面端开发"),
                Pair("BandieraRosa", "功能与体验优化"),
                Pair("mikemikimike", "工程与打包发布")
            )
            for ((login, role) in core) {
                put(JSONObject().apply {
                    put("login", login)
                    put("role", role)
                    put("url", "https://github.com/$login")
                })
            }
        }
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("https://api.github.com/repos/yelle233/MoonBeam/contributors?per_page=30").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8000
                readTimeout = 8000
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("User-Agent", "MoonBeam-Android")
            }
            if (conn.responseCode !in 200..299) return fallback
            val arr = JSONArray(conn.inputStream.bufferedReader().readText())
            val parsed = JSONArray()
            for (i in 0 until arr.length()) {
                val entry = arr.optJSONObject(i) ?: continue
                val login = entry.optNonNullString("login").trim()
                val type = entry.optNonNullString("type")
                if (login.isEmpty() || type == "Bot" || login.endsWith("[bot]", ignoreCase = true)) continue
                val url = entry.optNonNullString("html_url").ifBlank { "https://github.com/$login" }
                parsed.put(JSONObject().apply {
                    put("login", login)
                    put("role", "")
                    put("url", url)
                })
            }
            if (parsed.length() == 0) fallback else parsed
        } catch (_: Exception) {
            fallback
        } finally {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    private fun errorEvent(requestId: String, msg: String): JSONObject {
        return JSONObject().apply {
            put("requestId", requestId)
            put("type", "error")
            put("error", msg)
        }
    }
}
