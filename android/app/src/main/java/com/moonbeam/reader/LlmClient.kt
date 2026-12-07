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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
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
            return "当前模型不支持图片输入，请在「设置 → 模型接口 → 视觉模型」中配置支持视觉的模型（如 gpt-4o、gemini-2.5-flash、qwen-vl-max）。"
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
                val imageDataUrl = resolveImageDataUrl(req)
                val hasImage = !imageDataUrl.isNullOrEmpty()
                // Vision model routing (#43): image requests go through the dedicated vision chain
                val cfg = if (hasImage) settingsStore.getVisionRuntimeConfig() else settingsStore.getRuntimeConfig()
                val useFast = req.optBoolean("useFastModel", false) && !hasImage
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

    /**
     * Native multi-session tutor chat mirroring desktop TutorChat: persists user/assistant
     * messages into the session, builds document context (full text or retrieved excerpts),
     * and streams the answer through the shared vision-aware streamChat pipeline.
     */
    fun startTutorChat(req: JSONObject, db: LibraryDatabase, emit: (JSONObject) -> Unit) {
        val requestId = req.optString("requestId", "")
        executor.execute {
            val fail = { msg: String ->
                emit(JSONObject().apply {
                    put("requestId", requestId)
                    put("type", "error")
                    put("error", msg)
                })
            }
            try {
                val sessionId = req.optString("sessionId", "")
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

                val quoteText = if (req.isNull("quoteText")) null else req.optString("quoteText", "").ifBlank { null }
                val priorExplanation = if (req.isNull("priorExplanation")) null else req.optString("priorExplanation", "").ifBlank { null }
                val imagePath = if (req.isNull("imagePath")) null else req.optString("imagePath", "").ifBlank { null }
                val currentPage = if (req.has("currentPage") && !req.isNull("currentPage")) req.optInt("currentPage") else null
                val includeFullText = req.optBoolean("includeFullText", false)
                val enableWebSearch = req.optBoolean("enableWebSearch", false)

                val userMsg = db.addChatMessage(sessionId, docId, "user", question, quoteText, imagePath, null, null, null)
                emit(JSONObject().apply {
                    put("requestId", requestId)
                    put("type", "chat-message")
                    put("message", userMsg)
                })

                // Build document context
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
                val evidence = JSONArray()
                var mode = "excerpts"
                if (includeFullText && totalChars in 1..48000) {
                    mode = "full"
                    var fullChars = 0
                    for (i in 0 until chunks.length()) {
                        val chunk = chunks.getJSONObject(i)
                        val content = chunk.optString("content", "")
                        if (fullChars + content.length > 48000) break
                        fullChars += content.length
                        evidence.put(addEvidence(chunk, content))
                    }
                } else {
                    val query = "$question ${quoteText ?: ""}".trim()
                    val seen = mutableSetOf<String>()
                    val collected = mutableListOf<JSONObject>()
                    val top = db.searchChunks(docId, query, 6)
                    for (i in 0 until top.length()) collected.add(top.getJSONObject(i))
                    if (currentPage != null) {
                        for (i in 0 until chunks.length()) {
                            val chunk = chunks.getJSONObject(i)
                            val pn = if (chunk.isNull("pageNumber")) null else chunk.optInt("pageNumber")
                            if (pn != null && Math.abs(pn - currentPage) <= 1) collected.add(chunk)
                        }
                    }
                    if (collected.isEmpty() && chunks.length() > 0) {
                        collected.add(chunks.getJSONObject(0))
                    }
                    var count = 0
                    for (chunk in collected) {
                        val cid = chunk.optString("id", "")
                        if (seen.contains(cid)) continue
                        seen.add(cid)
                        count += 1
                        evidence.put(addEvidence(chunk, chunk.optString("content", "").take(2200)))
                        if (count >= 8) break
                    }
                }

                // Conversation history: last 10 turns before the just-saved user message
                val historyArr = db.listChatMessages(sessionId)
                val history = mutableListOf<JSONObject>()
                for (i in 0 until historyArr.length()) {
                    val m = historyArr.getJSONObject(i)
                    if (m.optString("id") == userMsg.optString("id")) continue
                    history.add(m)
                }
                val recentHistory = history.takeLast(10)

                val customPrompts = settingsStore.getPublicSettings().optJSONObject("customPrompts")
                val instruction = customPrompts?.optString("ask", "")?.trim().orEmpty().ifBlank {
                    "你是 MoonBeam 阅读助手，结合当前文档直接回答用户问题。语言简明、重点突出、避免套话与冗长铺垫；数学公式使用 \$...\$ 或 \$\$...\$\$。"
                }

                val systemSb = StringBuilder(instruction)
                systemSb.append("\n\n当前文档：").append(doc.optString("title", ""))
                val outline = if (doc.isNull("outlineMd")) "" else doc.optString("outlineMd", "")
                if (outline.isNotBlank()) {
                    systemSb.append("\n\n文档导读：\n").append(outline.take(1200))
                }
                if (evidence.length() > 0) {
                    systemSb.append("\n\n参考原文片段：\n")
                    for (i in 0 until evidence.length()) {
                        val ev = evidence.getJSONObject(i)
                        systemSb.append("[原文 ").append(ev.optInt("index")).append("] ").append(ev.optString("label")).append("\n").append(ev.optString("excerpt")).append("\n\n")
                    }
                }
                if (!quoteText.isNullOrBlank()) {
                    systemSb.append("\n用户选中的原文：\n").append(quoteText.take(1200))
                }
                if (!priorExplanation.isNullOrBlank()) {
                    systemSb.append("\n已有解析（供参考）：\n").append(priorExplanation.take(800))
                }

                val messages = JSONArray()
                messages.put(JSONObject().apply {
                    put("role", "system")
                    put("content", systemSb.toString())
                })
                for (m in recentHistory) {
                    messages.put(JSONObject().apply {
                        put("role", m.optString("role", "user"))
                        put("content", m.optString("content", "").take(2000))
                    })
                }
                messages.put(JSONObject().apply {
                    put("role", "user")
                    put("content", question)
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
                }

                streamChat(streamReq) { ev ->
                    if (ev.optString("type") == "done") {
                        val fullText = ev.optString("fullText", "")
                        if (fullText.isBlank()) {
                            fail("模型未返回正文，请重试。")
                            return@streamChat
                        }
                        try {
                            val sources = ev.optJSONArray("sources")
                            val assistantMsg = db.addChatMessage(
                                sessionId, docId, "assistant", fullText,
                                null, null, sources, evidence, null
                            )
                            emit(JSONObject().apply {
                                put("requestId", requestId)
                                put("type", "chat-message")
                                put("message", assistantMsg)
                            })
                            emit(ev)
                        } catch (e: Exception) {
                            fail(e.message ?: "保存回答失败")
                        }
                    } else {
                        emit(ev)
                    }
                }
            } catch (e: Exception) {
                fail(e.message ?: e.javaClass.simpleName)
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
                            if (name.endsWith(".apk", ignoreCase = true) && url.startsWith("https://")) {
                                asset = JSONObject().apply {
                                    put("name", name)
                                    put("url", url)
                                    put("size", a.optLong("size", 0L))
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
