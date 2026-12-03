package com.moonbeam.reader

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var dataRootDir: File
    private lateinit var db: LibraryDatabase
    private lateinit var settingsStore: SettingsStore
    private lateinit var llmClient: LlmClient

    private val ioExecutor = Executors.newFixedThreadPool(4)
    private var pendingImportCallId: String? = null
    private var pendingExternalUri: Uri? = null
    private var rendererReady = false
    private var lastBackPressMs = 0L

    private val openDocsLauncher = registerForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        val callId = pendingImportCallId
        pendingImportCallId = null
        if (callId == null) return@registerForActivityResult
        ioExecutor.execute {
            val result = importContentUris(uris)
            sendNativeResponse(callId, true, result.toString())
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        dataRootDir = File(filesDir, "moonbeam").apply { mkdirs() }
        db = LibraryDatabase(this, dataRootDir)
        db.cleanupOrphanCaptures()
        settingsStore = SettingsStore(this, dataRootDir)
        llmClient = LlmClient(settingsStore)

        extractExternalUri(intent)?.let { pendingExternalUri = it }

        webView = WebView(this)
        setContentView(webView)

        setupInsets()
        setupWebView()
        setupBackNavigation()

        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val uri = extractExternalUri(intent) ?: return
        if (rendererReady) {
            importAndNotifyExternal(uri)
        } else {
            pendingExternalUri = uri
        }
    }

    override fun onDestroy() {
        llmClient.abortAll()
        db.close()
        webView.destroy()
        super.onDestroy()
    }

    private fun extractExternalUri(intent: Intent?): Uri? {
        if (intent == null) return null
        return when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> intent.getParcelableExtra(Intent.EXTRA_STREAM)
            else -> null
        }
    }

    private fun setupInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(webView) { v, insets ->
            val sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density
            val topDp = (sysBars.top / density).toInt()
            val bottomDp = (sysBars.bottom / density).toInt()
            // Apply IME bottom padding directly on WebView so chat composer lifts smoothly above soft keyboard
            v.setPadding(0, 0, 0, ime.bottom)
            injectInsets(topDp, if (ime.bottom > 0) 0 else bottomDp)
            insets
        }
    }

    private fun injectInsets(topDp: Int, bottomDp: Int) {
        webView.post {
            webView.evaluateJavascript("window.__onMoonbeamInsets && window.__onMoonbeamInsets($topDp, $bottomDp);", null)
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "Boolean(window.__MOONBEAM_HANDLE_BACK__ && window.__MOONBEAM_HANDLE_BACK__())"
                ) { result ->
                    if (result == "true") return@evaluateJavascript
                    val now = System.currentTimeMillis()
                    if (now - lastBackPressMs < 2000L) {
                        finish()
                    } else {
                        lastBackPressMs = now
                        Toast.makeText(this@MainActivity, "再按一次退出 MoonBeam", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        })
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.PathHandler { relPath ->
                val clean = relPath.trimStart('/')
                val assetPath = if (clean.isEmpty()) "www/index.html" else "www/$clean"
                try {
                    val stream = assets.open(assetPath)
                    val mime = guessMimeType(assetPath)
                    WebResourceResponse(mime, "UTF-8", stream)
                } catch (_: Exception) {
                    null
                }
            })
            .addPathHandler("/docfile/", WebViewAssetLoader.PathHandler { docIdRaw ->
                serveDocumentBinary(Uri.decode(docIdRaw.trimStart('/')))
            })
            .addPathHandler("/moonbeam-asset/", WebViewAssetLoader.PathHandler { relRaw ->
                serveUserAsset(Uri.decode(relRaw.trimStart('/')))
            })
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            mediaPlaybackRequiresUserGesture = false
            textZoom = 100
        }

        webView.addJavascriptInterface(NativeBridge(), "__MOONBEAM_ANDROID__")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val uri = request.url
                if (uri.scheme == "moonbeam-asset") {
                    val rel = "${uri.host.orEmpty()}${uri.path.orEmpty()}".trimStart('/')
                    return serveUserAsset(Uri.decode(rel))
                }
                return assetLoader.shouldInterceptRequest(uri)
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                ViewCompat.requestApplyInsets(webView)
            }
        }
    }

    private fun guessMimeType(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase(Locale.ROOT)
        return when (ext) {
            "html" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "svg" -> "image/svg+xml"
            "woff" -> "font/woff"
            "woff2" -> "font/woff2"
            "ttf" -> "font/ttf"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "json" -> "application/json"
            "pdf" -> "application/pdf"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
    }

    private fun serveDocumentBinary(docId: String): WebResourceResponse {
        val doc = db.getDocument(docId)
            ?: return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        val rel = doc.optString("filePath", "")
        val file = File(dataRootDir, rel)
        if (!file.exists() || !file.isFile) {
            return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
        val headers = mapOf("Access-Control-Allow-Origin" to "*")
        return WebResourceResponse("application/octet-stream", null, 200, "OK", headers, FileInputStream(file))
    }

    private fun serveUserAsset(relPath: String): WebResourceResponse {
        val target = File(dataRootDir, relPath).canonicalFile
        val captures = db.capturesDir.canonicalFile.toPath()
        val files = db.filesDir.canonicalFile.toPath()
        val tPath = target.toPath()
        val allowed = (tPath != captures && tPath.startsWith(captures)) ||
            (tPath != files && tPath.startsWith(files) && Regex("^[^/\\\\]+-assets[/\\\\]").containsMatchIn(files.relativize(tPath).toString()))
        if (!allowed || !target.exists() || !target.isFile) {
            return WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
        val headers = mapOf("Access-Control-Allow-Origin" to "*")
        return WebResourceResponse(guessMimeType(target.name), null, 200, "OK", headers, FileInputStream(target))
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun resolveDisplayName(uri: Uri): String {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val name = c.getString(0)
                if (!name.isNullOrBlank()) return name
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "document.txt"
    }

    private fun extToFormat(fileName: String, mimeType: String?): Pair<String, String>? {
        val lower = fileName.lowercase(Locale.ROOT)
        return when {
            lower.endsWith(".pdf") || mimeType == "application/pdf" -> "pdf" to ".pdf"
            lower.endsWith(".md") || lower.endsWith(".markdown") || mimeType == "text/markdown" -> "md" to ".md"
            lower.endsWith(".docx") || mimeType == "application/vnd.openxmlformats-officedocument.wordprocessingml.document" -> "docx" to ".docx"
            lower.endsWith(".txt") || mimeType == "text/plain" -> "txt" to ".txt"
            else -> null
        }
    }

    private fun importContentUris(uris: List<Uri>): JSONObject {
        val imported = JSONArray()
        val skipped = JSONArray()
        for (uri in uris) {
            try {
                val fileName = resolveDisplayName(uri)
                val mime = contentResolver.getType(uri)
                val fmtPair = extToFormat(fileName, mime)
                if (fmtPair == null) {
                    skipped.put(JSONObject().apply {
                        put("filePath", fileName)
                        put("reason", "不支持的文件格式（仅支持 PDF / MD / DOCX / TXT）")
                    })
                    continue
                }
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: throw IllegalStateException("无法读取文件流")
                val hash = sha256Hex(bytes)
                val existing = db.findDocumentByHash(hash)
                if (existing != null) {
                    db.touchDocument(existing.getString("id"))
                    imported.put(db.getDocument(existing.getString("id")) ?: existing)
                    continue
                }
                val docId = UUID.randomUUID().toString()
                val relPath = "files/$docId${fmtPair.second}"
                File(dataRootDir, relPath).writeBytes(bytes)
                val title = fileName.substringBeforeLast('.').ifBlank { "未命名文档" }
                val record = db.insertDocument(docId, title, fmtPair.first, relPath, hash)
                imported.put(record)
            } catch (e: Exception) {
                skipped.put(JSONObject().apply {
                    put("filePath", uri.toString())
                    put("reason", e.message ?: "导入失败")
                })
            }
        }
        return JSONObject().apply {
            put("imported", imported)
            put("skipped", skipped)
        }
    }

    private fun importSampleDocument(): JSONObject {
        val bytes = SampleDoc.CONTENT.toByteArray(Charsets.UTF_8)
        val hash = sha256Hex(bytes)
        val existing = db.findDocumentByHash(hash)
        if (existing != null) {
            db.touchDocument(existing.getString("id"))
            return db.getDocument(existing.getString("id")) ?: existing
        }
        val docId = UUID.randomUUID().toString()
        val relPath = "files/$docId.md"
        File(dataRootDir, relPath).writeBytes(bytes)
        return db.insertDocument(docId, SampleDoc.TITLE, "md", relPath, hash)
    }

    private fun importAndNotifyExternal(uri: Uri) {
        ioExecutor.execute {
            val res = importContentUris(listOf(uri))
            val imported = res.optJSONArray("imported")
            if (imported != null && imported.length() > 0) {
                sendNativeEvent("app:open-document", imported.getJSONObject(0).toString())
            }
        }
    }

    private fun sendNativeResponse(callId: String, ok: Boolean, payloadJson: String) {
        val js = "window.__onMoonbeamNativeResponse && window.__onMoonbeamNativeResponse(${JSONObject.quote(callId)}, $ok, ${JSONObject.quote(payloadJson)});"
        runOnUiThread { webView.evaluateJavascript(js, null) }
    }

    private fun sendNativeEvent(channel: String, payloadJson: String) {
        val js = "window.__onMoonbeamNativeEvent && window.__onMoonbeamNativeEvent(${JSONObject.quote(channel)}, ${JSONObject.quote(payloadJson)});"
        runOnUiThread { webView.evaluateJavascript(js, null) }
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun syncSystemBars(isDark: Boolean, bgColorHex: String) {
            runOnUiThread {
                try {
                    val color = Color.parseColor(bgColorHex)
                    window.decorView.setBackgroundColor(color)
                    val ctrl = WindowInsetsControllerCompat(window, window.decorView)
                    ctrl.isAppearanceLightStatusBars = !isDark
                    ctrl.isAppearanceLightNavigationBars = !isDark
                } catch (_: Exception) {
                    // ignore invalid color
                }
            }
        }

        @JavascriptInterface
        fun showNativeToast(message: String) {
            runOnUiThread { Toast.makeText(this@MainActivity, message, Toast.LENGTH_SHORT).show() }
        }

        @JavascriptInterface
        fun invoke(callId: String, method: String, argsJson: String) {
            if (method == "doc:open-dialog") {
                runOnUiThread {
                    pendingImportCallId = callId
                    openDocsLauncher.launch(
                        arrayOf(
                            "application/pdf",
                            "text/markdown",
                            "text/plain",
                            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                            "*/*"
                        )
                    )
                }
                return
            }

            ioExecutor.execute {
                try {
                    val args = if (argsJson.isBlank()) JSONArray() else JSONArray(argsJson)
                    val result: Any? = when (method) {
                        "doc:list" -> db.listDocuments()
                        "doc:import-sample" -> importSampleDocument()
                        "doc:read-cover" -> db.readDocumentCover(args.getString(0), args.getString(1))
                        "doc:set-favorite" -> { db.setDocumentFavorite(args.getString(0), args.getBoolean(1)); null }
                        "doc:mark-opened" -> db.markDocumentOpened(args.getString(0))
                        "reading:record-interval" -> {
                            db.recordReadingInterval(args.getString(0), args.getLong(1), args.getLong(2))
                            null
                        }
                        "reading:list-days" -> db.listReadingDays(args.getString(0))
                        "doc:get-chunks" -> db.getChunks(args.getString(0))
                        "doc:save-chunks" -> { db.replaceChunks(args.getString(0), args.getJSONArray(1)); null }
                        "doc:search-chunks" -> db.searchChunks(args.getString(0), args.getString(1), args.optInt(2, 5))
                        "doc:update-scroll" -> {
                            val pdfPage = if (args.isNull(2)) null else args.getInt(2)
                            val pct = if (args.isNull(3)) null else args.getInt(3)
                            db.updateScrollPos(args.getString(0), args.getDouble(1), pdfPage, pct)
                            null
                        }
                        "doc:update-outline" -> { db.updateOutline(args.getString(0), args.getString(1)); null }
                        "doc:delete" -> { db.deleteDocument(args.getString(0)); null }
                        "capture:save" -> {
                            val dataUrl = args.getString(0)
                            val b64 = dataUrl.substringAfter("base64,", "")
                            if (b64.isEmpty()) throw IllegalArgumentException("无效截图数据")
                            val id = UUID.randomUUID().toString()
                            val rel = "captures/$id.png"
                            File(dataRootDir, rel).writeBytes(Base64.decode(b64, Base64.DEFAULT))
                            rel
                        }
                        "note:list" -> db.listNotes(args.getString(0))
                        "note:create" -> db.createNote(args.getJSONObject(0))
                        "note:update" -> db.updateNote(args.getJSONObject(0))
                        "note:delete" -> { db.deleteNote(args.getString(0)); null }
                        "note:export" -> JSONObject().apply { put("canceled", true) }
                        "chat:list" -> db.listChatMessages(args.getString(0))
                        "chat:add" -> db.addChatMessage(args.getJSONObject(0))
                        "chat:clear" -> { db.clearChatMessages(args.getString(0)); null }
                        "settings:get" -> settingsStore.getPublicSettings()
                        "settings:save" -> settingsStore.saveSettings(args.getJSONObject(0))
                        "settings:test-llm" -> llmClient.testConnection(args.optJSONObject(0) ?: JSONObject())
                        "settings:fetch-llm-models" -> llmClient.fetchModels(args.optJSONObject(0) ?: JSONObject())
                        "settings:get-data-dir" -> dataRootDir.absolutePath
                        "app:get-version" -> "1.0.3"
                        "shell:open-external" -> {
                            val rawUrl = args.getString(0)
                            if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
                                runOnUiThread {
                                    try {
                                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl)))
                                    } catch (_: Exception) {}
                                }
                            }
                            null
                        }
                        "llm:stream-start" -> {
                            llmClient.streamChat(args.getJSONObject(0)) { ev ->
                                sendNativeEvent("llm:stream-event", ev.toString())
                            }
                            null
                        }
                        "llm:stream-abort" -> { llmClient.abort(args.getString(0)); null }
                        "app:renderer-ready" -> {
                            rendererReady = true
                            val ext = pendingExternalUri
                            pendingExternalUri = null
                            if (ext != null) importAndNotifyExternal(ext)
                            null
                        }
                        else -> null
                    }
                    val encoded = when (result) {
                        null -> ""
                        is JSONObject, is JSONArray, is Number, is Boolean -> result.toString()
                        else -> JSONObject.quote(result.toString())
                    }
                    sendNativeResponse(callId, true, encoded)
                } catch (e: Exception) {
                    val err = JSONObject().apply { put("message", e.message ?: e.javaClass.simpleName) }
                    sendNativeResponse(callId, false, err.toString())
                }
            }
        }
    }
}
