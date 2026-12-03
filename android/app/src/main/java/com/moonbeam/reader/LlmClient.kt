package com.moonbeam.reader

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class LlmClient(
    private val settingsStore: SettingsStore,
    private val rootDir: File
) {
    private val executor = Executors.newCachedThreadPool()
    private val activeControllers = ConcurrentHashMap<String, Pair<AtomicBoolean, HttpURLConnection?>>()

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

    private fun formatHttpError(status: Int, body: String, hasImage: Boolean = false): String {
        val lower = body.lowercase()
        if (hasImage && (status == 400 || status == 422) &&
            (lower.contains("image") || lower.contains("vision") || lower.contains("multimodal") || lower.contains("content"))
        ) {
            return "当前主力模型不支持图片输入，请在「设置」中切换为支持视觉的模型（如 gpt-4o、gemini-2.5-flash、claude-3-5-sonnet、qwen-vl-max）。"
        }
        return when (status) {
            401 -> "鉴权失败 (401)：请检查设置中的 API Key 是否正确或已过期。"
            403 -> "访问被拒绝 (403)：当前 API Key 权限不足或被服务商拦截。"
            404 -> "接口或模型不存在 (404)：请核对 Base URL（通常以 /v1 结尾）和模型名称是否正确。"
            429 -> "请求过于频繁或额度不足 (429)：请稍后重试或检查账户余额。"
            else -> "模型接口返回错误 ($status)${if (body.isNotBlank()) "：${body.trim().take(240)}" else ""}"
        }
    }

    fun abort(requestId: String) {
        val pair = activeControllers.remove(requestId) ?: return
        pair.first.set(true)
        try { pair.second?.disconnect() } catch (_: Exception) {}
    }

    fun abortAll() {
        for (id in activeControllers.keys.toList()) abort(id)
    }

    private fun performWebSearch(query: String, cfg: RuntimeLlmConfig): JSONArray {
        val results = JSONArray()
        val encoded = URLEncoder.encode(query, "UTF-8")
        try {
            when (cfg.searchProvider) {
                "tavily" -> {
                    if (cfg.searchApiKey.isEmpty()) return results
                    val conn = (URL("https://api.tavily.com/search").openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 12000
                        readTimeout = 15000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                    }
                    val body = JSONObject().apply {
                        put("api_key", cfg.searchApiKey)
                        put("query", query)
                        put("max_results", 5)
                    }
                    conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    if (conn.responseCode in 200..299) {
                        val json = JSONObject(conn.inputStream.bufferedReader().readText())
                        val arr = json.optJSONArray("results") ?: JSONArray()
                        for (i in 0 until minOf(5, arr.length())) {
                            val r = arr.getJSONObject(i)
                            results.put(
                                JSONObject().apply {
                                    put("title", r.optNonNullString("title"))
                                    put("url", r.optNonNullString("url"))
                                    put("snippet", r.optNonNullString("content").take(300))
                                }
                            )
                        }
                    }
                    conn.disconnect()
                }
                "serper" -> {
                    if (cfg.searchApiKey.isEmpty()) return results
                    val conn = (URL("https://google.serper.dev/search").openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 12000
                        readTimeout = 15000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("X-API-KEY", cfg.searchApiKey)
                    }
                    val body = JSONObject().apply { put("q", query); put("num", 5) }
                    conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    if (conn.responseCode in 200..299) {
                        val json = JSONObject(conn.inputStream.bufferedReader().readText())
                        val arr = json.optJSONArray("organic") ?: JSONArray()
                        for (i in 0 until minOf(5, arr.length())) {
                            val r = arr.getJSONObject(i)
                            results.put(
                                JSONObject().apply {
                                    put("title", r.optNonNullString("title"))
                                    put("url", r.optNonNullString("link"))
                                    put("snippet", r.optNonNullString("snippet").take(300))
                                }
                            )
                        }
                    }
                    conn.disconnect()
                }
                "bocha" -> {
                    if (cfg.searchApiKey.isEmpty()) return results
                    val conn = (URL("https://api.bochaai.com/v1/web-search").openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 12000
                        readTimeout = 15000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer ${cfg.searchApiKey}")
                    }
                    val body = JSONObject().apply { put("query", query); put("count", 5); put("summary", true) }
                    conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    if (conn.responseCode in 200..299) {
                        val json = JSONObject(conn.inputStream.bufferedReader().readText())
                        val arr = json.optJSONObject("data")?.optJSONObject("webPages")?.optJSONArray("value") ?: JSONArray()
                        for (i in 0 until minOf(5, arr.length())) {
                            val r = arr.getJSONObject(i)
                            results.put(
                                JSONObject().apply {
                                    put("title", r.optNonNullString("name"))
                                    put("url", r.optNonNullString("url"))
                                    put("snippet", r.optNonNullString("summary", r.optNonNullString("snippet")).take(300))
                                }
                            )
                        }
                    }
                    conn.disconnect()
                }
                "searxng" -> {
                    val base = cfg.searxngUrl.trim().trimEnd('/')
                    if (base.isEmpty()) return results
                    val conn = (URL("$base/search?q=$encoded&format=json").openConnection() as HttpURLConnection).apply {
                        connectTimeout = 10000
                        readTimeout = 12000
                    }
                    if (conn.responseCode in 200..299) {
                        val json = JSONObject(conn.inputStream.bufferedReader().readText())
                        val arr = json.optJSONArray("results") ?: JSONArray()
                        for (i in 0 until minOf(5, arr.length())) {
                            val r = arr.getJSONObject(i)
                            results.put(
                                JSONObject().apply {
                                    put("title", r.optNonNullString("title"))
                                    put("url", r.optNonNullString("url"))
                                    put("snippet", r.optNonNullString("content").take(300))
                                }
                            )
                        }
                    }
                    conn.disconnect()
                }
                else -> {
                    // DuckDuckGo HTML fallback
                    val conn = (URL("https://html.duckduckgo.com/html/?q=$encoded").openConnection() as HttpURLConnection).apply {
                        connectTimeout = 10000
                        readTimeout = 12000
                        setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) MoonBeam/1.0")
                    }
                    if (conn.responseCode in 200..299) {
                        val html = conn.inputStream.bufferedReader().readText()
                        val regex = Regex("<a[^>]*class=\"result__a\"[^>]*href=\"([^\"]+)\"[^>]*>([\\s\\S]*?)</a>")
                        for (m in regex.findAll(html).take(5)) {
                            val rawUrl = m.groupValues[1]
                            val title = m.groupValues[2].replace(Regex("<[^>]+>"), "").trim()
                            results.put(
                                JSONObject().apply {
                                    put("title", title)
                                    put("url", rawUrl)
                                    put("snippet", "")
                                }
                            )
                        }
                    }
                    conn.disconnect()
                }
            }
        } catch (_: Exception) {
            // graceful search fallback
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
                val cfg = settingsStore.getRuntimeConfig()
                val useFast = req.optBoolean("useFastModel", false)
                val targetModel = if (useFast && cfg.fastModel.isNotBlank()) cfg.fastModel else cfg.model
                if (cfg.baseUrl.isBlank()) {
                    emit(errorEvent(requestId, "尚未配置 Base URL，请前往「设置」填写模型接口地址。"))
                    return@execute
                }
                if (cfg.apiKey.isBlank() && !isLocalEndpoint(cfg.baseUrl)) {
                    emit(errorEvent(requestId, "尚未配置 API Key，请前往「设置」填写接口密钥。"))
                    return@execute
                }
                if (targetModel.isBlank()) {
                    emit(errorEvent(requestId, "尚未填写模型名称，请前往「设置」配置主力模型。"))
                    return@execute
                }

                var sources = JSONArray()
                val searchQuery = req.optNonNullString("searchQuery")
                if (req.optBoolean("enableWebSearch", false) && searchQuery.isNotBlank()) {
                    emit(JSONObject().apply {
                        put("requestId", requestId)
                        put("type", "status")
                        put("status", "正在联网检索外部资料…")
                    })
                    sources = performWebSearch(searchQuery, cfg)
                    if (cancelled.get()) return@execute
                    if (sources.length() > 0) {
                        emit(JSONObject().apply {
                            put("requestId", requestId)
                            put("type", "sources")
                            put("sources", sources)
                        })
                    }
                }

                val imageDataUrl = resolveImageDataUrl(req)
                val hasImage = !imageDataUrl.isNullOrEmpty()
                val incomingMsgs = req.getJSONArray("messages")
                val messages = JSONArray()
                var lastUserIndex = -1
                for (i in 0 until incomingMsgs.length()) {
                    val m = incomingMsgs.getJSONObject(i)
                    if (i == incomingMsgs.length() - 1 && sources.length() > 0 && m.optString("role") == "user") {
                        val sb = StringBuilder("以下是联网检索到的外部参考资料，请结合这些资料补充说明，并在回答末尾用 Markdown 列出可点击引用 [来源标题](URL)：\n\n")
                        for (sIdx in 0 until sources.length()) {
                            val s = sources.getJSONObject(sIdx)
                            sb.append("[${sIdx + 1}] ${s.optString("title")}\nURL: ${s.optString("url")}\n摘要: ${s.optString("snippet").ifEmpty { "（无摘要）" }}\n\n")
                        }
                        messages.put(JSONObject().apply {
                            put("role", "system")
                            put("content", sb.toString())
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

                val payload = JSONObject().apply {
                    put("model", targetModel)
                    put("messages", messages)
                    put("stream", true)
                    put("temperature", req.optDouble("temperature", cfg.temperature))
                    val maxTok = if (!req.isNull("maxTokens")) req.optInt("maxTokens") else cfg.maxTokens
                    if (maxTok != null && maxTok > 0) put("max_tokens", maxTok)
                }

                conn = (URL(buildCompletionsUrl(cfg.baseUrl)).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 20000
                    readTimeout = 90000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Accept", "text/event-stream")
                    if (cfg.apiKey.isNotBlank()) setRequestProperty("Authorization", "Bearer ${cfg.apiKey}")
                }
                activeControllers[requestId] = cancelled to conn

                conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }

                val code = conn.responseCode
                if (code !in 200..299) {
                    val errText = try { conn.errorStream?.bufferedReader()?.readText() ?: "" } catch (_: Exception) { "" }
                    if (!cancelled.get()) emit(errorEvent(requestId, formatHttpError(code, errText, hasImage)))
                    return@execute
                }

                val fullText = StringBuilder()
                var thinkingNotified = false
                BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                    var line: String?
                    while (reader.readLine().also { line = it } != null) {
                        if (cancelled.get()) return@execute
                        val trimmed = line?.trim() ?: continue
                        if (!trimmed.startsWith("data:")) continue
                        val dataStr = trimmed.removePrefix("data:").trim()
                        if (dataStr == "[DONE]") break
                        try {
                            val chunk = JSONObject(dataStr)
                            val errObj = chunk.optJSONObject("error")
                            val errMsg = errObj.optNonNullString("message")
                            if (errMsg.isNotBlank()) {
                                emit(errorEvent(requestId, errMsg))
                                return@execute
                            }
                            val choice = chunk.optJSONArray("choices")?.optJSONObject(0)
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
                    emit(JSONObject().apply {
                        put("requestId", requestId)
                        put("type", "done")
                        put("fullText", fullText.toString())
                        put("sources", sources)
                    })
                }
            } catch (e: Exception) {
                if (!cancelled.get()) {
                    emit(errorEvent(requestId, "网络连接失败：${e.message ?: e.javaClass.simpleName}"))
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
            conn = (URL(buildCompletionsUrl(baseUrl)).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15000
                readTimeout = 15000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                if (apiKey.isNotBlank()) setRequestProperty("Authorization", "Bearer $apiKey")
            }
            val body = JSONObject().apply {
                put("model", model)
                put("messages", JSONArray().put(JSONObject().apply { put("role", "user"); put("content", "Reply with OK") }))
                put("max_tokens", 5)
                put("stream", false)
            }
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val latency = System.currentTimeMillis() - started
            val code = conn.responseCode
            if (code !in 200..299) {
                val errBody = try { conn.errorStream?.bufferedReader()?.readText() ?: "" } catch (_: Exception) { "" }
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
                val errBody = try { conn.errorStream?.bufferedReader()?.readText() ?: "" } catch (_: Exception) { "" }
                JSONObject().apply {
                    put("ok", false)
                    put("models", JSONArray())
                    put("message", formatHttpError(code, errBody))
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
                val modelsArr = JSONArray().apply { collected.forEach { put(it) } }
                JSONObject().apply {
                    put("ok", collected.isNotEmpty())
                    put("models", modelsArr)
                    put("message", if (collected.isNotEmpty()) "已获取 ${collected.size} 个模型" else "接口返回空模型列表")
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

    private fun errorEvent(requestId: String, msg: String): JSONObject {
        return JSONObject().apply {
            put("requestId", requestId)
            put("type", "error")
            put("error", msg)
        }
    }
}
