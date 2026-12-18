package com.moonbeam.reader

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import android.view.ActionMode
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.net.URL
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.roundToInt

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private var activeActionMode: ActionMode? = null
    private lateinit var dataRootDir: File
    private lateinit var db: LibraryDatabase
    private lateinit var settingsStore: SettingsStore
    private lateinit var llmClient: LlmClient
    private lateinit var pluginStore: PluginStore
    private lateinit var comicAuthStore: ComicAuthStore
    private lateinit var appUpdater: AppUpdater

    private val ioExecutor = Executors.newFixedThreadPool(4)
    // Network-bound bridge calls run on their own pool so a slow request cannot stall local data calls.
    private val netExecutor = Executors.newCachedThreadPool()
    private val networkMethods = setOf(
        "plugin:read-cover", "plugin:marketplace-index", "plugin:install-marketplace", "plugin:install-github",
        "plugin:check-updates", "plugin:update", "plugin:http-fetch", "plugin:ai-complete", "plugin:ai-stream-start",
        "settings:test-llm", "settings:fetch-llm-models", "app:check-updates", "app:download-update",
        "app:get-contributors"
    )
    private val siteNetExecutor = Executors.newFixedThreadPool(12)
    private val siteHttpClient = SiteHttpClient()
    private lateinit var siteAssetCache: SiteAssetCache
    private lateinit var siteRenderHost: SiteRenderHost
    private val siteNetMethods = setOf("site-http:fetch", "site:cache-assets", "site-render:page")
    private val comicNetMethods = setOf(
        "comic:fetch-http",
        "comic:render-page",
        "comic:cache-remote-page",
        "comic:save-remote-comic",
        "suwayomi:login"
    )
    private val suwayomiLoginMutation =
        "mutation(\$input: LoginInput!) { login(input: \$input) { accessToken refreshToken } }"
    private var pendingImportCallId: String? = null
    private var pendingComicFolderCallId: String? = null
    private var pendingCoverCall: Triple<String, String, String>? = null
    private var pendingExportCall: Pair<String, String>? = null
    private var pendingFontImportCallId: String? = null
    private var pendingPluginInstallCallId: String? = null
    private var pendingExternalUri: Uri? = null
    private var rendererReady = false
    private var lastBackPressMs = 0L

    private val systemFontDirs = listOf(
        File("/system/fonts"),
        File("/product/fonts"),
        File("/vendor/fonts")
    )

    private val importFontLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        val callId = pendingFontImportCallId
        pendingFontImportCallId = null
        if (callId == null) return@registerForActivityResult
        if (uri == null) {
            sendNativeResponse(callId, true, "null")
            return@registerForActivityResult
        }
        ioExecutor.execute {
            try {
                val rawName = resolveDisplayName(uri)
                val ext = rawName.substringAfterLast('.', "").lowercase(Locale.ROOT)
                if (ext !in setOf("ttf", "otf", "ttc", "woff", "woff2")) {
                    throw IllegalArgumentException("请选择有效的字体文件（.ttf / .otf / .woff2）")
                }
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: throw IllegalStateException("无法读取字体文件")
                if (bytes.size > 40 * 1024 * 1024) {
                    throw IllegalArgumentException("字体文件不能超过 40 MB")
                }
                val fontsDir = File(dataRootDir, "files/fonts").apply { mkdirs() }
                val safeFileName = sanitizeFilename(rawName)
                File(fontsDir, safeFileName).writeBytes(bytes)
                val displayName = formatFontDisplayName(safeFileName)
                val url = "https://appassets.androidplatform.net/userfont/${Uri.encode(safeFileName)}"
                sendNativeResponse(
                    callId,
                    true,
                    JSONObject().apply {
                        put("name", displayName)
                        put("fileName", safeFileName)
                        put("url", url)
                        put("source", "custom")
                    }.toString()
                )
            } catch (e: Exception) {
                val err = JSONObject().apply { put("message", e.message ?: "导入字体失败") }
                sendNativeResponse(callId, false, err.toString())
            }
        }
    }

    private val installLocalPluginLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        val callId = pendingPluginInstallCallId
        pendingPluginInstallCallId = null
        if (callId == null) return@registerForActivityResult
        if (uri == null) {
            sendNativeResponse(callId, true, "null")
            return@registerForActivityResult
        }
        ioExecutor.execute {
            try {
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: throw IllegalStateException("无法读取所选插件压缩包")
                val rec = pluginStore.installFromZipBytes(bytes, "local", null, null)
                sendNativeResponse(callId, true, rec.toString())
            } catch (e: Exception) {
                val err = JSONObject().apply { put("message", e.message ?: "插件安装失败") }
                sendNativeResponse(callId, false, err.toString())
            }
        }
    }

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

    private val chooseComicFolderLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocumentTree()
    ) { uri ->
        val callId = pendingComicFolderCallId
        pendingComicFolderCallId = null
        if (callId == null) return@registerForActivityResult
        if (uri == null) {
            val empty = JSONObject().apply {
                put("imported", JSONArray())
                put("skipped", JSONArray())
            }
            sendNativeResponse(callId, true, empty.toString())
            return@registerForActivityResult
        }
        ioExecutor.execute {
            val result = handlePickedComicTree(uri)
            sendNativeResponse(callId, true, result.toString())
        }
    }

    private val chooseCoverLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        val pending = pendingCoverCall
        pendingCoverCall = null
        if (pending == null) return@registerForActivityResult
        val (callId, targetId, kind) = pending
        if (uri == null) {
            sendNativeResponse(callId, true, "null")
            return@registerForActivityResult
        }
        ioExecutor.execute {
            try {
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: throw IllegalStateException("无法读取图片，请选择有效的 PNG 或 JPEG 文件")
                if (bytes.size > 20 * 1024 * 1024) {
                    throw IllegalArgumentException("封面图片不能超过 20 MB")
                }
                val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                    ?: throw IllegalArgumentException("无法读取图片，请选择有效的 PNG 或 JPEG 文件")
                val scale = min(1f, min(540f / decoded.width, 800f / decoded.height))
                val resized = if (scale < 1f) {
                    Bitmap.createScaledBitmap(
                        decoded,
                        maxOf(1, (decoded.width * scale).roundToInt()),
                        maxOf(1, (decoded.height * scale).roundToInt()),
                        true
                    )
                } else decoded
                val out = ByteArrayOutputStream()
                resized.compress(Bitmap.CompressFormat.PNG, 100, out)
                if (resized !== decoded) resized.recycle()
                decoded.recycle()
                val coverId = when (kind) {
                    "group" -> db.setShelfGroupCover(targetId, out.toByteArray())
                    "site" -> db.setSiteCover(targetId, out.toByteArray())
                    else -> db.setDocumentCover(targetId, out.toByteArray())
                }
                sendNativeResponse(callId, true, JSONObject.quote(coverId))
            } catch (e: Exception) {
                val err = JSONObject().apply { put("message", e.message ?: "更换封面失败") }
                sendNativeResponse(callId, false, err.toString())
            }
        }
    }

    private val exportNotesLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("text/markdown")
    ) { uri ->
        val pending = pendingExportCall
        pendingExportCall = null
        if (pending == null) return@registerForActivityResult
        val (callId, docId) = pending
        if (uri == null) {
            sendNativeResponse(callId, true, JSONObject().apply { put("canceled", true) }.toString())
            return@registerForActivityResult
        }
        ioExecutor.execute {
            try {
                val doc = db.getDocument(docId) ?: throw IllegalStateException("未找到文档")
                val notes = db.listNotes(docId)
                val md = buildNotesExportMarkdown(doc, notes)
                contentResolver.openOutputStream(uri)?.use { it.write(md.toByteArray(Charsets.UTF_8)) }
                    ?: throw IllegalStateException("无法写入导出文件")
                val displayName = resolveDisplayName(uri)
                sendNativeResponse(
                    callId,
                    true,
                    JSONObject().apply {
                        put("canceled", false)
                        put("filePath", displayName)
                    }.toString()
                )
            } catch (e: Exception) {
                val err = JSONObject().apply { put("message", e.message ?: "导出笔记失败") }
                sendNativeResponse(callId, false, err.toString())
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        dataRootDir = File(filesDir, "moonbeam").apply { mkdirs() }
        db = LibraryDatabase(this, dataRootDir)
        db.cleanupOrphanCaptures()
        ioExecutor.execute { db.recoverSiteStages() }
        settingsStore = SettingsStore(this, dataRootDir)
        llmClient = LlmClient(settingsStore, dataRootDir)
        pluginStore = PluginStore(this, dataRootDir, settingsStore)
        comicAuthStore = ComicAuthStore(dataRootDir)
        siteAssetCache = SiteAssetCache(db, siteHttpClient, db.filesDir)
        siteRenderHost = SiteRenderHost(this, siteHttpClient)
        appUpdater = AppUpdater(this)

        extractExternalUri(intent)?.let { pendingExternalUri = it }

        rootContainer = FrameLayout(this)
        webView = WebView(this)
        rootContainer.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootContainer)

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

    @Suppress("DEPRECATION")
    override fun onLowMemory() {
        super.onLowMemory()
        ComicArchive.closeAll()
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            ComicArchive.closeAll()
        }
    }

    override fun onDestroy() {
        appUpdater.cancelDownload {}
        llmClient.abortAll()
        llmClient.shutdown()
        ioExecutor.shutdownNow()
        netExecutor.shutdownNow()
        ComicArchive.closeAll()
        siteRenderHost.dispose()
        siteNetExecutor.shutdownNow()
        db.close()
        webView.destroy()
        super.onDestroy()
    }

    private fun extractExternalUri(intent: Intent?): Uri? {
        if (intent == null) return null
        return when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) ?: run {
                // Plain text shared without a file has nothing to import; say so instead of doing nothing.
                Toast.makeText(this, "MoonBeam 只能接收文档文件（PDF、EPUB、Word、Markdown、TXT）", Toast.LENGTH_LONG).show()
                null
            }
            else -> null
        }
    }

    private fun setupInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { v, insets ->
            val sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density
            val topDp = ceil(sysBars.top / density).toInt()
            val bottomDp = ceil(sysBars.bottom / density).toInt()
            val leftDp = ceil(sysBars.left / density).toInt()
            val rightDp = ceil(sysBars.right / density).toInt()
            val imeBottomDp = ceil(ime.bottom / density).toInt()
            // Pad the wrapping FrameLayout rather than WebView itself so the
            // WebView layout viewport shrinks cleanly above the soft keyboard.
            v.setPadding(0, 0, 0, ime.bottom)
            injectInsets(topDp, if (ime.bottom > 0) 0 else bottomDp, leftDp, rightDp, imeBottomDp)
            WindowInsetsCompat.CONSUMED
        }
    }

    override fun onActionModeStarted(mode: ActionMode?) {
        activeActionMode = mode
        super.onActionModeStarted(mode)
    }

    override fun onActionModeFinished(mode: ActionMode?) {
        if (activeActionMode === mode) {
            activeActionMode = null
        }
        super.onActionModeFinished(mode)
    }

    private fun injectInsets(topDp: Int, bottomDp: Int, leftDp: Int, rightDp: Int, imeBottomDp: Int = 0) {
        webView.post {
            webView.evaluateJavascript(
                "window.__onMoonbeamInsets && window.__onMoonbeamInsets($topDp, $bottomDp, $leftDp, $rightDp, $imeBottomDp);",
                null
            )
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
                serveMoonbeamAsset(relRaw.trimStart('/'))
            })
            .addPathHandler("/sysfont/", WebViewAssetLoader.PathHandler { nameRaw ->
                serveSystemFont(Uri.decode(nameRaw.trimStart('/')))
            })
            .addPathHandler("/userfont/", WebViewAssetLoader.PathHandler { nameRaw ->
                serveUserFont(Uri.decode(nameRaw.trimStart('/')))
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
                    val rawRel = "${uri.host.orEmpty()}${uri.encodedPath.orEmpty()}".trimStart('/')
                    return serveMoonbeamAsset(rawRel)
                }
                return assetLoader.shouldInterceptRequest(uri)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (uri.host.equals("appassets.androidplatform.net", ignoreCase = true)) return true
                if (uri.scheme in setOf("http", "https", "mailto")) {
                    try {
                        view.context.startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {}
                    return true
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                ViewCompat.requestApplyInsets(rootContainer)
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
            "otf" -> "font/otf"
            "ttc" -> "font/collection"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "avif" -> "image/avif"
            "bmp" -> "image/bmp"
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
        if (doc.optString("format", "") == "epub") {
            val bookJson = File(db.filesDir, "$docId-assets/book.json")
            if (!EpubArchive.isArchiveCurrent(bookJson)) {
                try {
                    EpubArchive.extractAndArchive(file.readBytes(), docId, db.filesDir)
                } catch (_: Exception) {}
            }
            if (!bookJson.exists()) {
                return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
            val headers = mapOf("Access-Control-Allow-Origin" to "*")
            return WebResourceResponse("application/json", "UTF-8", 200, "OK", headers, FileInputStream(bookJson))
        }
        val headers = mapOf("Access-Control-Allow-Origin" to "*")
        return WebResourceResponse("application/octet-stream", null, 200, "OK", headers, FileInputStream(file))
    }

    private fun formatFontDisplayName(fileName: String): String {
        val base = fileName.substringBeforeLast('.')
        return base
            .replace(Regex("-(Regular|Normal|Book|Medium)$", RegexOption.IGNORE_CASE), "")
            .replace(Regex("[_-]+"), " ")
            .trim()
            .ifEmpty { base }
    }

    private fun isRegularStyleFont(fileName: String): Boolean {
        val lower = fileName.lowercase(Locale.ROOT)
        if (lower.contains("emoji") || lower.contains("symbol") || lower.contains("math") ||
            lower.contains("clock") || lower.contains("comingsoon") || lower.contains("dancing") ||
            lower.contains("carrois") || lower.contains("cutive") || lower.contains("fallback") ||
            lower.contains("keyguard")
        ) return false
        val weightExcludes = listOf("bold", "italic", "thin", "light", "black", "condensed", "medium", "semibold", "extrabold", "heavy", "oblique")
        return weightExcludes.none { lower.contains(it) } || lower.contains("regular")
    }

    // Reject Noto fonts for exotic non-CJK scripts (NotoSansAdlam, NotoSerifCuneiform, …)
    // while keeping bare NotoSans/NotoSerif, NotoSansMono, and CJK/SC/TC/JP/KR/HK variants.
    private fun isExoticNotoScriptFont(fileName: String): Boolean {
        val base = fileName.substringBeforeLast('.').lowercase(Locale.ROOT)
        val weightTokens = setOf(
            "regular", "normal", "book", "medium", "display", "ui", "bold", "italic",
            "thin", "light", "black", "condensed", "semibold", "extrabold", "heavy", "oblique", "variable"
        )
        for (prefix in listOf("notosans", "noto_sans", "notoserif", "noto_serif")) {
            if (!base.startsWith(prefix)) continue
            val rest = base.removePrefix(prefix).trimStart('-', '_')
            if (rest.isEmpty()) return false
            val tokens = rest.split('-', '_').filter { it.isNotEmpty() && it !in weightTokens }
            if (tokens.isEmpty()) return false
            val family = tokens.first()
            val allowed = family == "mono" || family == "cjk" || family == "sc" || family == "tc" ||
                family == "jp" || family == "kr" || family == "hk" ||
                family.startsWith("cjk")
            return !allowed
        }
        return false
    }

    private fun isUsefulReadingSystemFont(fileName: String): Boolean {
        if (!isRegularStyleFont(fileName)) return false
        if (isExoticNotoScriptFont(fileName)) return false
        return true
    }

    private fun formatSystemFontDisplayName(fileName: String): String {
        val cleanName = formatFontDisplayName(fileName)
        val lower = fileName.lowercase(Locale.ROOT)
        return when {
            lower.startsWith("notosanscjk") || lower.startsWith("noto_sans_cjk") ->
                "思源黑体 (Noto Sans CJK)"
            lower.startsWith("notoserifcjk") || lower.startsWith("noto_serif_cjk") ->
                "思源宋体 (Noto Serif CJK)"
            lower.startsWith("sourcehansans") -> "思源黑体 (Source Han Sans)"
            lower.startsWith("sourcehanserif") -> "思源宋体 (Source Han Serif)"
            lower.startsWith("harmonyos") -> "鸿蒙黑体 (HarmonyOS Sans)"
            lower.startsWith("misans") -> "小米字体 (MiSans)"
            lower.startsWith("opposans") -> "OPPO Sans"
            lower.startsWith("oneplussans") -> "OnePlus Sans"
            lower.startsWith("robotomono") || lower.startsWith("droidsansmono") ->
                "等宽字体 ($cleanName)"
            lower.startsWith("robotoserif") || lower.startsWith("notoserif") || lower.startsWith("droidserif") ->
                "衬线体 ($cleanName)"
            lower.startsWith("robotoflex") || lower.startsWith("roboto") ->
                "Roboto 无衬线"
            else -> cleanName
        }
    }

    private fun listInstalledFonts(): JSONObject {
        val seen = linkedMapOf<String, JSONObject>()
        var defaultSerifUrl: String? = null
        var defaultMonoUrl: String? = null

        val userFontsDir = File(dataRootDir, "files/fonts")
        if (userFontsDir.exists()) {
            userFontsDir.listFiles()?.sortedBy { it.name.lowercase(Locale.ROOT) }?.forEach { f ->
                val ext = f.extension.lowercase(Locale.ROOT)
                if (f.isFile && ext in setOf("ttf", "otf", "ttc", "woff", "woff2")) {
                    val displayName = formatFontDisplayName(f.name)
                    seen[displayName.lowercase(Locale.ROOT)] = JSONObject().apply {
                        put("name", displayName)
                        put("fileName", f.name)
                        put("url", "https://appassets.androidplatform.net/userfont/${Uri.encode(f.name)}")
                        put("source", "custom")
                    }
                }
            }
        }

        val cjkSerifPriority = listOf("notoserifcjk", "sourcehanserif", "songti", "stsong", "fangsong", "noto_serif", "notoserif", "droidserif")
        val sysFiles = mutableListOf<File>()
        for (dir in systemFontDirs) {
            if (dir.exists() && dir.isDirectory) {
                dir.listFiles()?.forEach { f ->
                    val ext = f.extension.lowercase(Locale.ROOT)
                    if (f.isFile && ext in setOf("ttf", "otf", "ttc")) sysFiles.add(f)
                }
            }
        }

        for (needle in cjkSerifPriority) {
            if (defaultSerifUrl != null) break
            val hit = sysFiles.firstOrNull { f ->
                val l = f.name.lowercase(Locale.ROOT)
                l.contains(needle) && (l.contains("regular") || !l.contains("bold"))
            }
            if (hit != null) {
                defaultSerifUrl = "https://appassets.androidplatform.net/sysfont/${Uri.encode(hit.name)}"
            }
        }
        val monoHit = sysFiles.firstOrNull { f ->
            val l = f.name.lowercase(Locale.ROOT)
            (l.contains("mono") || l.contains("courier")) && (l.contains("regular") || !l.contains("bold"))
        }
        if (monoHit != null) {
            defaultMonoUrl = "https://appassets.androidplatform.net/sysfont/${Uri.encode(monoHit.name)}"
        }

        sysFiles.sortedBy { it.name.lowercase(Locale.ROOT) }.forEach { f ->
            if (!isUsefulReadingSystemFont(f.name)) return@forEach
            val displayName = formatSystemFontDisplayName(f.name)
            val key = displayName.lowercase(Locale.ROOT)
            if (!seen.containsKey(key)) {
                seen[key] = JSONObject().apply {
                    put("name", displayName)
                    put("fileName", f.name)
                    put("url", "https://appassets.androidplatform.net/sysfont/${Uri.encode(f.name)}")
                    put("source", "system")
                }
            }
        }

        val arr = JSONArray()
        seen.values.forEach { arr.put(it) }
        return JSONObject().apply {
            put("fonts", arr)
            put("defaultSerifUrl", defaultSerifUrl ?: JSONObject.NULL)
            put("defaultMonoUrl", defaultMonoUrl ?: JSONObject.NULL)
        }
    }

    private fun serveSystemFont(fileName: String): WebResourceResponse {
        val clean = File(fileName).name
        for (dir in systemFontDirs) {
            if (!dir.exists()) continue
            val candidate = File(dir, clean).canonicalFile
            val dirPath = dir.canonicalFile.toPath()
            if (candidate.toPath().startsWith(dirPath) && candidate.exists() && candidate.isFile) {
                val headers = mapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Cache-Control" to "public, max-age=31536000"
                )
                return WebResourceResponse(guessMimeType(candidate.name), null, 200, "OK", headers, FileInputStream(candidate))
            }
        }
        return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }

    private fun serveUserFont(fileName: String): WebResourceResponse {
        val fontsDir = File(dataRootDir, "files/fonts").canonicalFile
        val candidate = File(fontsDir, File(fileName).name).canonicalFile
        if (!candidate.toPath().startsWith(fontsDir.toPath()) || !candidate.exists() || !candidate.isFile) {
            return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
        val headers = mapOf(
            "Access-Control-Allow-Origin" to "*",
            "Cache-Control" to "public, max-age=31536000"
        )
        return WebResourceResponse(guessMimeType(candidate.name), null, 200, "OK", headers, FileInputStream(candidate))
    }

    private fun serveMoonbeamAsset(rawRel: String): WebResourceResponse {
        val clean = rawRel.trimStart('/')
        val comicMatch = COMIC_ASSET_PATH_RE.matchEntire(clean)
        if (comicMatch != null) {
            val docId = Uri.decode(comicMatch.groupValues[1])
            val pageIndex = comicMatch.groupValues[2].toIntOrNull() ?: 0
            return serveComicPage(docId, pageIndex)
        }
        return serveUserAsset(Uri.decode(clean))
    }

    private fun comicNotFoundResponse(): WebResourceResponse {
        return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }

    private fun serveComicPage(docId: String, pageIndex: Int): WebResourceResponse {
        if (docId.isEmpty() || docId.contains("..") || docId.contains('/') || docId.contains('\\') || pageIndex <= 0) {
            return comicNotFoundResponse()
        }
        val doc = db.getDocument(docId) ?: return comicNotFoundResponse()
        if (doc.optString("format", "") != "comic") {
            return comicNotFoundResponse()
        }
        val relFilePath = doc.optString("filePath", "").ifBlank { null }
        val manifest = try {
            ComicArchive.readOrRebuildManifest(docId, relFilePath, dataRootDir, db.filesDir)
        } catch (_: Exception) {
            return comicNotFoundResponse()
        }
        val pages = manifest.optJSONArray("pages") ?: return comicNotFoundResponse()
        var targetPage: JSONObject? = null
        val fastCandidate = pages.optJSONObject(pageIndex - 1)
        if (fastCandidate != null && fastCandidate.optInt("index", -1) == pageIndex) {
            targetPage = fastCandidate
        } else {
            for (i in 0 until pages.length()) {
                val p = pages.optJSONObject(i) ?: continue
                if (p.optInt("index", -1) == pageIndex) {
                    targetPage = p
                    break
                }
            }
        }
        if (targetPage == null) return comicNotFoundResponse()

        var resolvedMime = targetPage.optString("mime", "image/jpeg").ifBlank { "image/jpeg" }
        val locator = targetPage.optJSONObject("locator") ?: return comicNotFoundResponse()
        val stream: InputStream = try {
            when (locator.optString("kind", "")) {
                "zip" -> {
                    val archiveRel = relFilePath ?: return comicNotFoundResponse()
                    val filesRoot = db.filesDir.canonicalFile.toPath()
                    val cbzFile = File(dataRootDir, archiveRel).canonicalFile
                    val cbzPath = cbzFile.toPath()
                    if (cbzPath == filesRoot || !cbzPath.startsWith(filesRoot) || !cbzFile.exists() || !cbzFile.isFile) {
                        return comicNotFoundResponse()
                    }
                    val entryName = locator.optString("entryName", "")
                    if (!ComicArchive.isSafeEntryPath(entryName)) {
                        return comicNotFoundResponse()
                    }
                    ComicArchive.openZipEntryStream(cbzFile, entryName)
                }
                "file" -> {
                    val pageRel = locator.optString("relPath", "")
                    if (pageRel.isEmpty() || pageRel.contains("..")) {
                        return comicNotFoundResponse()
                    }
                    val assetsDir = File(db.filesDir, "$docId-assets").canonicalFile
                    val assetsPath = assetsDir.toPath()
                    val target = File(assetsDir, pageRel).canonicalFile
                    val targetPath = target.toPath()
                    if (targetPath == assetsPath || !targetPath.startsWith(assetsPath) || !target.exists() || !target.isFile) {
                        return comicNotFoundResponse()
                    }
                    FileInputStream(target)
                }
                "remote" -> {
                    val cached = ComicArchive.cacheRemotePage(
                        docId = docId,
                        pageIndex = pageIndex,
                        rootDir = dataRootDir,
                        filesDir = db.filesDir,
                        db = db,
                        httpClient = siteHttpClient,
                        authStore = comicAuthStore
                    )
                    resolvedMime = cached.mime
                    FileInputStream(cached.file)
                }
                else -> return comicNotFoundResponse()
            }
        } catch (_: Exception) {
            return comicNotFoundResponse()
        }

        val headers = mapOf(
            "Access-Control-Allow-Origin" to "*",
            "Cache-Control" to "public, max-age=31536000, immutable"
        )
        return WebResourceResponse(resolvedMime, null, 200, "OK", headers, stream)
    }

    private fun serveUserAsset(relPath: String): WebResourceResponse {
        val target = File(dataRootDir, relPath).canonicalFile
        val siteAsset = Regex("^files/site-([^/\\\\]+)-assets/([^/\\\\]+)$").matchEntire(relPath.replace('\\', '/'))
        if (siteAsset != null && !target.exists()) {
            val stored = siteAsset.groupValues[2]
            val asset = if (stored == "." || stored == "..") null
            else siteAssetCache.fetchAssetOnDemand(siteAsset.groupValues[1], stored)
            if (asset != null) {
                return WebResourceResponse(asset.mime, null, 200, "OK", mapOf("Access-Control-Allow-Origin" to "*"), ByteArrayInputStream(asset.bytes))
            }
        }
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

    private fun detectImportFormat(fileName: String, mimeType: String?): Pair<String, String>? {
        val lower = fileName.lowercase(Locale.ROOT)
        return when {
            lower.endsWith(".pdf") -> "pdf" to ".pdf"
            lower.endsWith(".md") || lower.endsWith(".markdown") -> "md" to ".md"
            lower.endsWith(".docx") -> "docx" to ".docx"
            lower.endsWith(".txt") -> "txt" to ".txt"
            lower.endsWith(".epub") -> "epub" to ".epub"
            lower.endsWith(".cbz") || lower.endsWith(".zip") -> "comic" to ".cbz"
            mimeType == "application/pdf" -> "pdf" to ".pdf"
            mimeType == "text/markdown" -> "md" to ".md"
            mimeType == "application/vnd.openxmlformats-officedocument.wordprocessingml.document" -> "docx" to ".docx"
            mimeType == "application/epub+zip" -> "epub" to ".epub"
            mimeType == "application/vnd.comicbook+zip" || mimeType == "application/x-cbz" -> "comic" to ".cbz"
            mimeType == "application/zip" || mimeType == "application/x-zip-compressed" -> "comic" to ".cbz"
            mimeType == "text/plain" -> "txt" to ".txt"
            else -> null
        }
    }

    private fun importContentUris(uris: List<Uri>): JSONObject {
        val imported = JSONArray()
        val skipped = JSONArray()
        for (uri in uris) {
            var temp: File? = null
            try {
                val fileName = resolveDisplayName(uri)
                val mime = contentResolver.getType(uri)
                val fmtPair = detectImportFormat(fileName, mime)
                if (fmtPair == null) {
                    skipped.put(JSONObject().apply {
                        put("filePath", fileName)
                        put("reason", "未找到受支持的文档格式")
                    })
                    continue
                }
                // Stream to disk while hashing so a large document never has to fit in memory.
                val staged = File(db.filesDir, "import-${UUID.randomUUID()}.tmp")
                temp = staged
                val digest = MessageDigest.getInstance("SHA-256")
                (contentResolver.openInputStream(uri) ?: throw IllegalStateException("无法读取文件流")).use { input ->
                    staged.outputStream().use { output ->
                        val buffer = ByteArray(1 shl 16)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            digest.update(buffer, 0, read)
                            output.write(buffer, 0, read)
                        }
                    }
                }
                val hash = digest.digest().joinToString("") { "%02x".format(it) }
                val existing = db.findDocumentByHash(hash)
                if (existing != null) {
                    val existingId = existing.getString("id")
                    if (fmtPair.first == "epub") {
                        val bookJson = File(db.filesDir, "$existingId-assets/book.json")
                        val archivedEpub = File(dataRootDir, existing.optString("filePath", ""))
                        if (!bookJson.exists() && archivedEpub.exists()) {
                            try {
                                EpubArchive.extractAndArchive(archivedEpub.readBytes(), existingId, db.filesDir)
                            } catch (_: Exception) {}
                        }
                    } else if (fmtPair.first == "comic") {
                        try {
                            ComicArchive.readOrRebuildManifest(
                                existingId,
                                existing.optString("filePath", "").ifBlank { null },
                                dataRootDir,
                                db.filesDir
                            )
                        } catch (_: Exception) {}
                    }
                    db.touchDocument(existingId)
                    imported.put(db.getDocument(existingId) ?: existing)
                    continue
                }
                val docId = UUID.randomUUID().toString()
                val relPath = "files/$docId${fmtPair.second}"
                val target = File(dataRootDir, relPath)
                if (!staged.renameTo(target)) staged.copyTo(target, overwrite = true)
                var title = fileName.substringBeforeLast('.').ifBlank { "未命名文档" }
                var epubCoverBytes: ByteArray? = null
                var comicCoverPng: ByteArray? = null
                val assetsDir = File(db.filesDir, "$docId-assets")
                val record = try {
                    if (fmtPair.first == "epub") {
                        val parsed = EpubArchive.extractAndArchive(target.readBytes(), docId, db.filesDir)
                        if (!parsed.title.isNullOrBlank()) title = parsed.title
                        epubCoverBytes = parsed.coverBytes
                    } else if (fmtPair.first == "comic") {
                        val manifest = ComicArchive.buildAndWriteCbzManifest(target, docId, db.filesDir)
                        val firstPage = manifest.optJSONArray("pages")?.optJSONObject(0)
                        val entryName = firstPage?.optJSONObject("locator")?.optString("entryName", "")
                        if (!entryName.isNullOrEmpty()) {
                            comicCoverPng = try {
                                ComicArchive.openZipEntryStream(target, entryName).use { stream ->
                                    ComicArchive.convertCoverToPng(stream.readBytes())
                                }
                            } catch (_: Exception) {
                                null
                            }
                        }
                    }
                    db.insertDocument(docId, title, fmtPair.first, relPath, hash)
                } catch (t: Throwable) {
                    if (fmtPair.first == "comic") {
                        ComicArchive.invalidateZipPool(target)
                    }
                    target.delete()
                    assetsDir.deleteRecursively()
                    ComicArchive.invalidateManifest(docId)
                    throw t
                }
                val coverPng = comicCoverPng ?: epubCoverBytes?.let { EpubArchive.convertCoverToPng(it) }
                if (coverPng != null) {
                    try {
                        db.setDocumentCover(docId, coverPng)
                        imported.put(db.getDocument(docId) ?: record)
                    } catch (_: Exception) {
                        imported.put(record)
                    }
                } else {
                    imported.put(record)
                }
            } catch (e: Exception) {
                skipped.put(JSONObject().apply {
                    put("filePath", uri.toString())
                    put("reason", e.message ?: "导入失败")
                })
            } catch (e: OutOfMemoryError) {
                skipped.put(JSONObject().apply {
                    put("filePath", uri.toString())
                    put("reason", "文件过大，内存不足，无法导入")
                })
            } finally {
                temp?.delete()
            }
        }
        return JSONObject().apply {
            put("imported", imported)
            put("skipped", skipped)
        }
    }

    private fun handlePickedComicTree(treeUri: Uri): JSONObject {
        val imported = JSONArray()
        val skipped = JSONArray()
        val docId = UUID.randomUUID().toString()
        val assetsDir = File(db.filesDir, "$docId-assets")
        try {
            val (_, coverBytes, fileHash) = ComicArchive.archiveSafFolder(this, treeUri, docId, db.filesDir)
            val existing = db.findDocumentByHash(fileHash)
            if (existing != null) {
                assetsDir.deleteRecursively()
                ComicArchive.invalidateManifest(docId)
                val existingId = existing.getString("id")
                db.touchDocument(existingId)
                imported.put(db.getDocument(existingId) ?: existing)
            } else {
                val title = ComicArchive.resolveSafFolderTitle(this, treeUri)
                val relPath = "files/$docId-assets/comic.json"
                val record = db.insertDocument(docId, title, "comic", relPath, fileHash)
                if (coverBytes != null) {
                    val coverPng = ComicArchive.convertCoverToPng(coverBytes)
                    if (coverPng != null) {
                        try {
                            db.setDocumentCover(docId, coverPng)
                        } catch (_: Exception) {
                        }
                    }
                }
                imported.put(db.getDocument(docId) ?: record)
            }
        } catch (_: OutOfMemoryError) {
            assetsDir.deleteRecursively()
            ComicArchive.invalidateManifest(docId)
            skipped.put(JSONObject().apply {
                put("filePath", treeUri.toString())
                put("reason", "文件过大，内存不足，无法导入")
            })
        } catch (e: Exception) {
            assetsDir.deleteRecursively()
            ComicArchive.invalidateManifest(docId)
            skipped.put(JSONObject().apply {
                put("filePath", treeUri.toString())
                put("reason", e.message ?: "导入漫画文件夹失败")
            })
        } catch (t: Throwable) {
            assetsDir.deleteRecursively()
            ComicArchive.invalidateManifest(docId)
            throw t
        }
        return JSONObject().apply {
            put("imported", imported)
            put("skipped", skipped)
        }
    }

    /**
     * Logs into a Suwayomi server with UI credentials. Stored username/password/custom headers are read natively and
     * overridden by non-empty request fields. The access token is saved as `apiKey` in the scoped Keystore store
     * when `persist` is true; it is only returned to JS for an unsaved test connection.
     */
    private fun handleSuwayomiLogin(req: JSONObject): JSONObject {
        val serverUrl = SiteHttpClient.optNonBlankString(req, "serverUrl")
            ?: throw IllegalArgumentException("suwayomi:login 缺少 serverUrl")
        val scopeId = SiteHttpClient.optNonBlankString(req, "scopeId")
        val stored = if (scopeId != null) comicAuthStore.getAuth(scopeId) else emptyMap()
        val username = SiteHttpClient.optNonBlankString(req, "username") ?: stored["username"].orEmpty()
        val password = req.optString("password").ifEmpty { stored["password"].orEmpty() }
        val customHeadersJson = SiteHttpClient.optNonBlankString(req, "customHeadersJson")
            ?: stored["customHeadersJson"].orEmpty()
        val base = serverUrl.trim().trimEnd('/').removeSuffix("/api/graphql").trimEnd('/')
        val origin = ComicArchive.getOriginSafe(base) ?: throw IllegalArgumentException("Suwayomi 服务器地址无效")
        val headers = LinkedHashMap(ComicAuthStore.buildAuthHeaders(mapOf("customHeadersJson" to customHeadersJson)))
        headers["Content-Type"] = "application/json"
        headers["Accept"] = "application/json"
        val body = JSONObject()
            .put("query", suwayomiLoginMutation)
            .put(
                "variables",
                JSONObject().put("input", JSONObject().put("username", username).put("password", password))
            )
            .toString()
        val res = siteHttpClient.fetchBytesWithHeaders(
            url = "$base/api/graphql",
            method = "POST",
            headers = headers,
            maxBytes = 1024 * 1024,
            explicitLanOrigin = origin,
            allowErrorBody = true,
            body = body,
            allowCustomHeaders = true
        )
        val payload = try {
            JSONObject(String(res.bytes, Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
        val token = payload.optJSONObject("data")?.optJSONObject("login")?.optString("accessToken").orEmpty()
        if (token.isEmpty()) {
            val detail = payload.optJSONArray("errors")?.optJSONObject(0)?.optString("message").orEmpty()
                .lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
            throw SiteHttpException(
                "ERR_AUTH_REQUIRED",
                if (detail.isEmpty()) "Suwayomi UI 登录失败，请检查用户名与密码" else "Suwayomi UI 登录失败：$detail"
            )
        }
        val persist = req.optBoolean("persist", false) && scopeId != null
        if (persist && scopeId != null) {
            comicAuthStore.saveAuth(scopeId, JSONObject().put("apiKey", token))
        }
        return JSONObject().put("ok", true).apply { if (!persist) put("accessToken", token) }
    }

    private fun handleComicFetchHttp(req: JSONObject): JSONObject {
        val url = SiteHttpClient.optNonBlankString(req, "url")
            ?: throw IllegalArgumentException("comic:fetch-http 缺少有效的 url")
        val method = SiteHttpClient.optNonBlankString(req, "method")?.uppercase(Locale.ROOT) ?: "GET"
        val maxBytes = req.optInt("maxBytes", SiteHttpClient.DEFAULT_MAX_BYTES)
            .coerceIn(1, SiteHttpClient.MAX_COMIC_PAGE_BYTES)
        val rawExplicitLanOrigin = SiteHttpClient.optNonBlankString(req, "explicitLanOrigin")
        val explicitLanOrigin = rawExplicitLanOrigin?.let { ComicArchive.getOriginSafe(it) ?: it }
        val etag = SiteHttpClient.optNonBlankString(req, "etag")
        val taskId = SiteHttpClient.optNonBlankString(req, "taskId")
        val sourceId = SiteHttpClient.optNonBlankString(req, "sourceId")
        val sourceOrigin = SiteHttpClient.optNonBlankString(req, "sourceOrigin")

        val body = if (req.isNull("body")) null else req.optString("body").ifEmpty { null }
        val mergedHeaders = SiteHttpClient.filterWhitelistedHeaders(req.optJSONObject("headers"), allowCustomHeaders = true)
        if (sourceId != null && sourceOrigin != null) {
            val targetOrigin = ComicArchive.getOriginSafe(url)
            val allowedOrigin = ComicArchive.getOriginSafe(sourceOrigin) ?: sourceOrigin.lowercase(Locale.ROOT)
            if (targetOrigin != null && targetOrigin == allowedOrigin) {
                val authHeaders = SiteHttpClient.filterWhitelistedHeaders(
                    ComicAuthStore.buildAuthHeaders(comicAuthStore.getAuth(sourceId)),
                    allowCustomHeaders = true
                )
                for ((k, v) in authHeaders) {
                    if (!mergedHeaders.containsKey(k)) {
                        mergedHeaders[k] = v
                    }
                }
            }
        }

        val res = siteHttpClient.fetchBytesWithHeaders(
            url = url,
            method = method,
            headers = mergedHeaders,
            etag = etag,
            maxBytes = maxBytes,
            explicitLanOrigin = explicitLanOrigin,
            taskId = taskId,
            allowErrorBody = true,
            body = body,
            allowCustomHeaders = true
        )
        val respHeaders = JSONObject()
        for ((k, v) in res.headers) {
            respHeaders.put(k, v)
        }
        return JSONObject().apply {
            put("status", res.status)
            put("finalUrl", res.finalUrl)
            put("contentType", res.contentType ?: JSONObject.NULL)
            put("headers", respHeaders)
            put("bodyBase64", Base64.encodeToString(res.bytes, Base64.NO_WRAP))
            put("notModified", res.notModified)
        }
    }

    private fun handleComicRenderPage(taskId: String, req: JSONObject): JSONObject {
        val urlStr = SiteHttpClient.optNonBlankString(req, "url")
            ?: throw IllegalArgumentException("renderPage 目标地址无效")
        val scopeOriginStr = SiteHttpClient.optNonBlankString(req, "scopeOrigin")
            ?: throw IllegalArgumentException("renderPage 目标地址无效")
        val targetUrl = try {
            URL(urlStr)
        } catch (_: Exception) {
            throw IllegalArgumentException("renderPage 目标地址无效")
        }
        val scopeUrl = try {
            URL(scopeOriginStr)
        } catch (_: Exception) {
            throw IllegalArgumentException("renderPage 目标地址无效")
        }
        if ((targetUrl.protocol != "http" && targetUrl.protocol != "https") ||
            (scopeUrl.protocol != "http" && scopeUrl.protocol != "https") ||
            targetUrl.userInfo != null ||
            scopeUrl.userInfo != null
        ) {
            throw SiteHttpException("ERR_OUT_OF_SCOPE", "renderPage 仅支持 HTTP/HTTPS 且不允许嵌入凭据")
        }
        val rawExplicitLanOrigin = SiteHttpClient.optNonBlankString(req, "explicitLanOrigin")
        val explicitLanOrigin = rawExplicitLanOrigin?.let { ComicArchive.getOriginSafe(it) ?: it }
        SiteHttpClient.checkHostSafety(targetUrl, explicitLanOrigin)
        SiteHttpClient.checkHostSafety(scopeUrl, explicitLanOrigin)
        val normalizedScopeOrigin = SiteHttpClient.originKey(scopeUrl)
        if (SiteHttpClient.originKey(targetUrl) != normalizedScopeOrigin) {
            throw SiteHttpException("ERR_OUT_OF_SCOPE", "renderPage 目标地址不在允许访问范围内")
        }
        val normalizedReq = JSONObject(req.toString()).apply {
            put("url", targetUrl.toString())
            put("scopeOrigin", normalizedScopeOrigin)
            if (explicitLanOrigin != null) put("explicitLanOrigin", explicitLanOrigin)
        }
        return siteRenderHost.render(taskId, normalizedReq)
    }

    private fun fetchRemoteComicCoverBestEffort(coverUrl: String?, manifest: JSONObject): ByteArray? {
        if (coverUrl.isNullOrBlank()) return null
        return try {
            val sourceOrigin = ComicArchive.getOriginSafe(
                manifest.optJSONObject("sourceMeta")?.let { SiteHttpClient.optNonBlankString(it, "sourceUrl") }
            )
            val headers = ComicArchive.buildRemoteAssetHeaders(coverUrl, manifest, comicAuthStore)
            val res = siteHttpClient.fetchBytesWithHeaders(
                url = coverUrl,
                method = "GET",
                headers = headers,
                maxBytes = 20 * 1024 * 1024,
                explicitLanOrigin = sourceOrigin,
                allowErrorBody = false
            )
            if (res.status !in 200..299 || res.bytes.isEmpty()) return null
            if (ComicArchive.detectComicImage(res.bytes) == null) return null
            ComicArchive.convertCoverToPng(res.bytes) ?: res.bytes
        } catch (_: Exception) {
            null
        }
    }

    private fun decodeCoverBase64BestEffort(rawBase64: String?): ByteArray? {
        if (rawBase64.isNullOrBlank()) return null
        return try {
            val bytes = Base64.decode(rawBase64, Base64.DEFAULT)
            if (bytes.isEmpty() || bytes.size > 20 * 1024 * 1024) return null
            if (ComicArchive.detectComicImage(bytes) == null) return null
            ComicArchive.convertCoverToPng(bytes) ?: bytes
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveRemoteComicCover(payload: JSONObject, manifest: JSONObject): ByteArray? {
        val explicitCoverUrl = SiteHttpClient.optNonBlankString(payload, "coverUrl")
        val metaCoverUrl = manifest.optJSONObject("sourceMeta")?.let { SiteHttpClient.optNonBlankString(it, "coverUrl") }
        val fallbackCoverUrl = SiteHttpClient.optNonBlankString(payload, "fallbackCoverUrl")
        val firstPageUrl = manifest.optJSONArray("pages")
            ?.optJSONObject(0)
            ?.optJSONObject("locator")
            ?.takeIf { it.optString("kind", "") == "remote" }
            ?.let { SiteHttpClient.optNonBlankString(it, "url") }

        val candidates = linkedSetOf<String>()
        for (url in listOf(explicitCoverUrl, metaCoverUrl, fallbackCoverUrl, firstPageUrl)) {
            if (!url.isNullOrBlank()) candidates.add(url)
        }
        for (url in candidates) {
            val bytes = fetchRemoteComicCoverBestEffort(url, manifest)
            if (bytes != null) return bytes
        }
        return decodeCoverBase64BestEffort(SiteHttpClient.optNonBlankString(payload, "coverBase64"))
    }

    private fun handleSaveRemoteComic(payload: JSONObject): JSONObject {
        val fileHash = SiteHttpClient.optNonBlankString(payload, "fileHash")
            ?: throw IllegalArgumentException("缺少有效的漫画 fileHash")
        val manifest = payload.optJSONObject("manifest")
            ?: throw IllegalArgumentException("缺少有效的漫画 manifest")
        val pages = manifest.optJSONArray("pages")
        if (manifest.optInt("v", -1) != ComicArchive.COMIC_ARCHIVE_VERSION || pages == null) {
            throw IllegalArgumentException("漫画 manifest 格式无效")
        }
        if (pages.length() > ComicArchive.MAX_COMIC_PAGES) {
            throw IllegalArgumentException("漫画总页数超出上限（${ComicArchive.MAX_COMIC_PAGES} 页）。")
        }
        val rawTitle = SiteHttpClient.optNonBlankString(payload, "title") ?: "未命名漫画"

        val existing = db.findDocumentByHash(fileHash)
        if (existing != null) {
            val existingId = existing.getString("id")
            db.touchDocument(existingId)
            var freshDoc = db.getDocument(existingId) ?: existing
            val effectiveManifest = try {
                val loaded = ComicArchive.readOrRebuildManifest(
                    existingId,
                    freshDoc.optString("filePath", "").ifBlank { null },
                    dataRootDir,
                    db.filesDir
                )
                val incomingMeta = manifest.optJSONObject("sourceMeta")
                val inAuthScope = incomingMeta?.let { SiteHttpClient.optNonBlankString(it, "authScopeId") }
                val inLibraryId = incomingMeta?.let { SiteHttpClient.optNonBlankString(it, "opdsLibraryId") }
                val loadedMeta = loaded.optJSONObject("sourceMeta")
                if (loadedMeta != null && (inAuthScope != null || inLibraryId != null)) {
                    val curAuthScope = SiteHttpClient.optNonBlankString(loadedMeta, "authScopeId")
                    val curLibraryId = SiteHttpClient.optNonBlankString(loadedMeta, "opdsLibraryId")
                    if ((inAuthScope != null && inAuthScope != curAuthScope) ||
                        (inLibraryId != null && inLibraryId != curLibraryId)
                    ) {
                        if (inAuthScope != null) loadedMeta.put("authScopeId", inAuthScope)
                        if (inLibraryId != null) loadedMeta.put("opdsLibraryId", inLibraryId)
                        ComicArchive.withManifestLock(existingId) {
                            ComicArchive.writeManifestAtomic(existingId, db.filesDir, loaded)
                        }
                    }
                }
                loaded
            } catch (_: Exception) {
                ComicArchive.withManifestLock(existingId) {
                    ComicArchive.writeManifestAtomic(existingId, db.filesDir, manifest)
                }
                manifest
            }
            if (freshDoc.isNull("coverId") || freshDoc.optString("coverId", "").isBlank()) {
                val coverPng = resolveRemoteComicCover(payload, effectiveManifest)
                if (coverPng != null) {
                    runCatching { db.setDocumentCover(existingId, coverPng) }
                    freshDoc = db.getDocument(existingId) ?: freshDoc
                }
            }
            return JSONObject().apply {
                put("doc", freshDoc)
                put("manifest", effectiveManifest)
                put("deduped", true)
            }
        }

        val coverPng = resolveRemoteComicCover(payload, manifest)

        val docId = UUID.randomUUID().toString()
        val relPath = "files/$docId-assets/comic.json"
        val assetsDir = File(db.filesDir, "$docId-assets")
        var inserted = false
        try {
            ComicArchive.withManifestLock(docId) {
                ComicArchive.writeManifestAtomic(docId, db.filesDir, manifest)
            }
            db.insertDocument(docId, rawTitle.trim().ifEmpty { "未命名漫画" }, "comic", relPath, fileHash)
            inserted = true
            if (coverPng != null) {
                runCatching { db.setDocumentCover(docId, coverPng) }
            }
            val doc = db.getDocument(docId) ?: throw IllegalStateException("写入漫画记录失败")
            return JSONObject().apply {
                put("doc", doc)
                put("manifest", manifest)
                put("deduped", false)
            }
        } catch (t: Throwable) {
            if (inserted) {
                runCatching { db.deleteDocument(docId) }
            }
            assetsDir.deleteRecursively()
            ComicArchive.invalidateManifest(docId)
            throw t
        }
    }

    private fun handleUpdateRemoteManifest(docId: String, manifest: JSONObject, options: JSONObject?): JSONObject {
        val doc = db.getDocument(docId)
        if (doc == null || doc.optString("format", "") != "comic") {
            throw IllegalArgumentException("漫画不存在")
        }
        val pages = manifest.optJSONArray("pages")
        if (manifest.optInt("v", -1) != ComicArchive.COMIC_ARCHIVE_VERSION || pages == null) {
            throw IllegalArgumentException("漫画 manifest 格式无效")
        }
        if (pages.length() > ComicArchive.MAX_COMIC_PAGES) {
            throw IllegalArgumentException("漫画总页数超出上限（${ComicArchive.MAX_COMIC_PAGES} 页）。")
        }
        ComicArchive.withManifestLock(docId) {
            ComicArchive.writeManifestAtomic(docId, db.filesDir, manifest)
        }
        val nextTitle = options?.let { SiteHttpClient.optNonBlankString(it, "title") }
        if (nextTitle != null && nextTitle != doc.optString("title", "")) {
            db.renameDocument(docId, nextTitle)
        }
        if (options?.optBoolean("touch", false) == true) {
            db.touchDocument(docId)
        }
        val freshDoc = db.getDocument(docId) ?: doc
        return JSONObject().apply {
            put("doc", freshDoc)
            put("manifest", manifest)
        }
    }

    private fun handleRemapComicNotePages(docId: String, remapObj: JSONObject): Int {
        val remap = HashMap<Int, Int>()
        val keys = remapObj.keys()
        while (keys.hasNext()) {
            val rawKey = keys.next()
            val oldPage = rawKey.toIntOrNull() ?: continue
            if (oldPage < 1 || remapObj.isNull(rawKey)) continue
            val nextVal = remapObj.opt(rawKey) as? Number ?: continue
            val nextPage = nextVal.toInt()
            if (nextVal.toDouble() == nextPage.toDouble() && nextPage >= 1) {
                remap[oldPage] = nextPage
            }
        }
        return db.remapComicNotePages(docId, remap)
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

    private fun sanitizeFilename(name: String): String {
        return name.replace(Regex("[<>:\"/\\\\|?*\\u0000-\\u001f]"), "_").trim().ifEmpty { "notes" }
    }

    private fun buildNotesExportMarkdown(doc: JSONObject, notes: JSONArray): String {
        val fmt = SimpleDateFormat("yyyy/MM/dd HH:mm:ss", Locale.CHINA)
        val colorLabels = mapOf(
            "amber" to "琥珀黄", "green" to "青草绿", "blue" to "晴空蓝", "rose" to "玫瑰粉",
            "purple" to "丁香紫", "teal" to "青黛绿", "orange" to "落日橙", "gray" to "云雾灰"
        )
        val title = doc.optString("title", "未命名文档")
        val format = doc.optString("format", "").uppercase(Locale.ROOT)
        val lines = mutableListOf(
            "# $title — MoonBeam 笔记",
            "",
            "- **文档格式**：`$format`",
            "- **笔记数量**：${notes.length()}",
            "- **导出时间**：${fmt.format(Date())}",
            ""
        )
        if (!doc.isNull("outlineMd")) {
            val outline = doc.optString("outlineMd", "").trim()
            if (outline.isNotEmpty()) {
                lines.addAll(listOf("## 全文脉络导读", "", outline, ""))
            }
        }
        lines.addAll(listOf("## 阅读摘录与思考", ""))
        if (notes.length() == 0) {
            lines.add("_暂无笔记。_")
            return lines.joinToString("\n")
        }
        val list = (0 until notes.length()).map { notes.getJSONObject(it) }
            .sortedBy { it.optLong("createdAt", 0L) }
        list.forEachIndexed { idx, note ->
            val timeStr = fmt.format(Date(note.optLong("createdAt", System.currentTimeMillis())))
            val colorId = note.optString("highlightColor", "amber")
            val colorLabel = colorLabels[colorId] ?: colorId
            val locParts = mutableListOf<String>()
            val anchor = note.optJSONObject("anchor")
            if (anchor != null && anchor.optString("kind") == "pdf") {
                locParts.add("第 ${anchor.optInt("pageNumber", 1)} 页")
            }
            locParts.add(colorLabel)
            locParts.add(timeStr)
            lines.addAll(listOf("### ${idx + 1}. ${locParts.joinToString(" · ")}", ""))
            if (!note.isNull("quoteText")) {
                val q = note.optString("quoteText", "")
                if (q.isNotEmpty()) {
                    lines.add(q.split(Regex("\\r?\\n")).joinToString("\n") { "> $it" })
                    lines.add("")
                }
            }
            if (!note.isNull("imagePath")) {
                val imgPath = note.optString("imagePath", "")
                val imgFile = File(dataRootDir, imgPath).canonicalFile
                val capturesRoot = db.capturesDir.canonicalFile
                val insideCaptures = imgFile.toPath() != capturesRoot.toPath() && imgFile.toPath().startsWith(capturesRoot.toPath())
                if (insideCaptures && imgFile.exists() && imgFile.isFile && imgFile.length() <= 2 * 1024 * 1024) {
                    val encoded = Base64.encodeToString(imgFile.readBytes(), Base64.NO_WRAP)
                    lines.add("![公式/图表截图](data:image/png;base64,$encoded)")
                } else {
                    lines.add("> _[附带公式/图表截图]_")
                }
                lines.add("")
            }
            val content = note.optString("contentMd", "").trim()
            if (content.isNotEmpty()) {
                lines.add(content)
                lines.add("")
            }
            lines.addAll(listOf("---", ""))
        }
        return lines.joinToString("\n")
    }

    private fun captureWebViewRegion(callId: String, rect: JSONObject) {
        runOnUiThread {
            var full: Bitmap? = null
            var cropped: Bitmap? = null
            var handedOff = false
            try {
                val density = resources.displayMetrics.density
                val vw = webView.width
                val vh = webView.height
                if (vw <= 0 || vh <= 0) throw IllegalStateException("页面不可用，无法截取画面")
                val rawFull = Bitmap.createBitmap(vw, vh, Bitmap.Config.ARGB_8888)
                full = rawFull
                val canvas = Canvas(rawFull)
                webView.draw(canvas)

                val px = (rect.optDouble("x", 0.0) * density).roundToInt().coerceIn(0, vw - 1)
                val py = (rect.optDouble("y", 0.0) * density).roundToInt().coerceIn(0, vh - 1)
                val pw = (rect.optDouble("width", 1.0) * density).roundToInt().coerceIn(1, vw - px)
                val ph = (rect.optDouble("height", 1.0) * density).roundToInt().coerceIn(1, vh - py)
                val rawCropped = Bitmap.createBitmap(rawFull, px, py, pw, ph)
                cropped = rawCropped
                if (rawCropped !== rawFull) {
                    rawFull.recycle()
                    full = null
                }

                handedOff = true
                ioExecutor.execute {
                    try {
                        val out = ByteArrayOutputStream()
                        rawCropped.compress(Bitmap.CompressFormat.PNG, 100, out)
                        val pngBytes = out.toByteArray()
                        val id = UUID.randomUUID().toString()
                        val rel = "captures/$id.png"
                        File(dataRootDir, rel).writeBytes(pngBytes)
                        val dataUrl = "data:image/png;base64," + Base64.encodeToString(pngBytes, Base64.NO_WRAP)
                        sendNativeResponse(
                            callId,
                            true,
                            JSONObject().apply {
                                put("imagePath", rel)
                                put("dataUrl", dataUrl)
                            }.toString()
                        )
                    } catch (e: Exception) {
                        val err = JSONObject().apply { put("message", e.message ?: "截图保存失败") }
                        sendNativeResponse(callId, false, err.toString())
                    } catch (_: OutOfMemoryError) {
                        val err = JSONObject().apply { put("message", "内存不足，无法保存截图") }
                        sendNativeResponse(callId, false, err.toString())
                    } finally {
                        if (!rawCropped.isRecycled) rawCropped.recycle()
                    }
                }
            } catch (e: Exception) {
                val err = JSONObject().apply { put("message", e.message ?: "截取画面失败") }
                sendNativeResponse(callId, false, err.toString())
            } catch (_: OutOfMemoryError) {
                val err = JSONObject().apply { put("message", "内存不足，无法截取画面") }
                sendNativeResponse(callId, false, err.toString())
            } finally {
                val f = full
                if (f != null && !f.isRecycled) f.recycle()
                if (!handedOff) {
                    val c = cropped
                    if (c != null && !c.isRecycled) c.recycle()
                }
            }
        }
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
        fun setCaptureMode(active: Boolean) {
            runOnUiThread {
                try {
                    if (!active) {
                        ViewCompat.setSystemGestureExclusionRects(webView, emptyList())
                        return@runOnUiThread
                    }
                    val density = resources.displayMetrics.density
                    val w = webView.width
                    val h = webView.height
                    if (w <= 0 || h <= 0) return@runOnUiThread
                    val stripW = (48 * density).toInt().coerceAtMost(w / 3)
                    val stripH = (200 * density).toInt().coerceAtMost(h)
                    val top = ((h - stripH) / 2).coerceAtLeast(0)
                    val bottom = (top + stripH).coerceAtMost(h)
                    val rects = listOf(
                        android.graphics.Rect(0, top, stripW, bottom),
                        android.graphics.Rect(w - stripW, top, w, bottom)
                    )
                    ViewCompat.setSystemGestureExclusionRects(webView, rects)
                } catch (_: Exception) {
                    // ignore gesture exclusion failures
                }
            }
        }

        @JavascriptInterface
        fun clearWebSelection() {
            runOnUiThread {
                try {
                    activeActionMode?.finish()
                } catch (_: Exception) {
                    // ignore
                }
                activeActionMode = null
                try {
                    webView.evaluateJavascript(
                        "window.getSelection && window.getSelection().removeAllRanges();",
                        null
                    )
                } catch (_: Exception) {
                    // ignore
                }
            }
        }

        @JavascriptInterface
        fun syncSystemBars(isDark: Boolean, bgColorHex: String) {
            runOnUiThread {
                try {
                    val color = Color.parseColor(bgColorHex)
                    window.decorView.setBackgroundColor(color)
                    rootContainer.setBackgroundColor(color)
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
                            "application/epub+zip",
                            "application/vnd.comicbook+zip",
                            "application/zip",
                            "*/*"
                        )
                    )
                }
                return
            }

            if (method == "doc:import-comic-folder") {
                runOnUiThread {
                    pendingComicFolderCallId = callId
                    chooseComicFolderLauncher.launch(null)
                }
                return
            }

            if (method == "doc:choose-cover") {
                val args = if (argsJson.isBlank()) JSONArray() else JSONArray(argsJson)
                val docId = args.getString(0)
                val owner = args.optString(1, "document")
                runOnUiThread {
                    pendingCoverCall = Triple(callId, docId, if (owner == "site") "site" else "doc")
                    chooseCoverLauncher.launch(arrayOf("image/png", "image/jpeg", "image/webp"))
                }
                return
            }
            if (method == "shelf-group:choose-cover") {
                val args = if (argsJson.isBlank()) JSONArray() else JSONArray(argsJson)
                val groupId = args.getString(0)
                runOnUiThread {
                    pendingCoverCall = Triple(callId, groupId, "group")
                    chooseCoverLauncher.launch(arrayOf("image/png", "image/jpeg", "image/webp"))
                }
                return
            }

            if (method == "note:export") {
                val args = if (argsJson.isBlank()) JSONArray() else JSONArray(argsJson)
                val docId = args.getString(0)
                ioExecutor.execute {
                    val doc = db.getDocument(docId)
                    if (doc == null) {
                        val err = JSONObject().apply { put("message", "未找到文档") }
                        sendNativeResponse(callId, false, err.toString())
                        return@execute
                    }
                    val defaultName = "${sanitizeFilename(doc.optString("title", "notes"))}-MoonBeam-notes.md"
                    runOnUiThread {
                        pendingExportCall = callId to docId
                        exportNotesLauncher.launch(defaultName)
                    }
                }
                return
            }

            if (method == "font:import") {
                runOnUiThread {
                    pendingFontImportCallId = callId
                    importFontLauncher.launch(arrayOf("font/*", "application/x-font-ttf", "application/x-font-otf", "*/*"))
                }
                return
            }

            if (method == "plugin:install-local-dialog") {
                runOnUiThread {
                    pendingPluginInstallCallId = callId
                    installLocalPluginLauncher.launch(arrayOf("application/zip", "application/octet-stream", "*/*"))
                }
                return
            }

            if (method == "capture:page-region") {
                val args = if (argsJson.isBlank()) JSONArray() else JSONArray(argsJson)
                captureWebViewRegion(callId, args.getJSONObject(0))
                return
            }

            val executor = when {
                method in siteNetMethods || method in comicNetMethods -> siteNetExecutor
                method in networkMethods -> netExecutor
                else -> ioExecutor
            }
            executor.execute {
                try {
                    val args = if (argsJson.isBlank()) JSONArray() else JSONArray(argsJson)
                    val result: Any? = when (method) {
                        "font:list" -> listInstalledFonts()
                        "doc:list" -> db.listDocuments()
                        "doc:import-sample" -> importSampleDocument()
                        "doc:read-cover" -> if (args.optString(2, "document") == "site") {
                            db.readSiteCover(args.getString(0), args.getString(1))
                        } else {
                            db.readDocumentCover(args.getString(0), args.getString(1))
                        }
                        "doc:reset-cover" -> {
                            if (args.optString(1, "document") == "site") db.resetSiteCover(args.getString(0))
                            else db.resetDocumentCover(args.getString(0))
                            null
                        }
                        "doc:set-favorite" -> { db.setDocumentFavorite(args.getString(0), args.getBoolean(1), args.optString(2, "document")); null }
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
                        "doc:read-comic-manifest" -> {
                            val docId = args.getString(0)
                            val doc = db.getDocument(docId)
                            if (doc == null || doc.optString("format", "") != "comic") {
                                throw IllegalArgumentException("漫画不存在")
                            }
                            val relFilePath = doc.optString("filePath", "").ifBlank { null }
                            ComicArchive.readOrRebuildManifest(docId, relFilePath, dataRootDir, db.filesDir)
                        }
                        "comic:list-plugin-sources" -> pluginStore.listEnabledComicSources()
                        "comic:get-auth-meta" -> comicAuthStore.getAuthMeta(args.getString(0))
                        "comic:save-auth" -> comicAuthStore.saveAuth(args.getString(0), args.getJSONObject(1))
                        "comic:fetch-http" -> handleComicFetchHttp(args.getJSONObject(0))
                        "suwayomi:login" -> handleSuwayomiLogin(args.getJSONObject(0))
                        "comic:render-page" -> {
                            if (args.length() == 1 && args.optJSONObject(0) != null) {
                                val req = args.getJSONObject(0)
                                val taskId = SiteHttpClient.optNonBlankString(req, "taskId")
                                    ?: "comic-render-${UUID.randomUUID()}"
                                handleComicRenderPage(taskId, req)
                            } else {
                                handleComicRenderPage(args.getString(0), args.getJSONObject(1))
                            }
                        }
                        "comic:save-remote-comic" -> handleSaveRemoteComic(args.getJSONObject(0))
                        "comic:update-remote-manifest" -> handleUpdateRemoteManifest(
                            args.getString(0),
                            args.getJSONObject(1),
                            if (args.length() > 2 && !args.isNull(2)) args.optJSONObject(2) else null
                        )
                        "comic:cache-remote-page" -> {
                            val docId = args.getString(0)
                            val pageIndex = args.getInt(1)
                            val taskId = if (args.length() > 2 && !args.isNull(2)) {
                                args.optString(2, "").ifBlank { null }
                            } else null
                            val cached = ComicArchive.cacheRemotePage(
                                docId = docId,
                                pageIndex = pageIndex,
                                rootDir = dataRootDir,
                                filesDir = db.filesDir,
                                db = db,
                                httpClient = siteHttpClient,
                                authStore = comicAuthStore,
                                taskId = taskId
                            )
                            JSONObject().apply {
                                put("cachedFile", cached.relCachedFile)
                                put("mime", cached.mime)
                                put("byteSize", cached.byteSize)
                            }
                        }
                        "comic:clear-cache" -> {
                            val docId = args.getString(0)
                            val doc = db.getDocument(docId)
                            if (doc == null || doc.optString("format", "") != "comic") {
                                throw IllegalArgumentException("漫画不存在")
                            }
                            val relFilePath = doc.optString("filePath", "").ifBlank { null }
                            ComicArchive.clearRemoteCache(docId, dataRootDir, db.filesDir, relFilePath)
                        }
                        "comic:cache-stats" -> {
                            val docId = args.getString(0)
                            val doc = db.getDocument(docId)
                            if (doc == null || doc.optString("format", "") != "comic") {
                                throw IllegalArgumentException("漫画不存在")
                            }
                            val relFilePath = doc.optString("filePath", "").ifBlank { null }
                            val manifest = ComicArchive.readOrRebuildManifest(docId, relFilePath, dataRootDir, db.filesDir)
                            ComicArchive.computeRemoteComicStats(docId, manifest)
                        }
                        "comic:remap-note-pages" -> handleRemapComicNotePages(args.getString(0), args.getJSONObject(1))
                        "doc:delete" -> {
                            val docId = args.getString(0)
                            val doc = db.getDocument(docId)
                            val cbzFile = if (doc != null && doc.optString("format", "") == "comic") {
                                val relFilePath = doc.optString("filePath", "").ifBlank { null }
                                if (relFilePath != null) {
                                    val lower = relFilePath.lowercase(Locale.ROOT)
                                    if (lower.endsWith(".cbz") || lower.endsWith(".zip")) {
                                        File(relFilePath).let {
                                            if (it.isAbsolute) it else File(dataRootDir, relFilePath)
                                        }
                                    } else null
                                } else null
                            } else null
                            if (cbzFile != null) {
                                ComicArchive.invalidateZipPool(cbzFile)
                            }
                            db.deleteDocument(docId)
                            ComicArchive.cancelRemoteDownloads(docId, siteHttpClient)
                            ComicArchive.withManifestLock(docId) {
                                if (cbzFile != null) {
                                    ComicArchive.invalidateZipPool(cbzFile)
                                }
                                if (doc != null && docId.isNotBlank() && !docId.contains("..") && !docId.contains('/') && !docId.contains('\\')) {
                                    val assetsDir = File(db.filesDir, "$docId-assets")
                                    val canonicalFiles = db.filesDir.canonicalFile.toPath()
                                    val canonicalAssets = assetsDir.canonicalFile.toPath()
                                    if (canonicalAssets.startsWith(canonicalFiles) && canonicalAssets != canonicalFiles && assetsDir.exists()) {
                                        assetsDir.deleteRecursively()
                                    }
                                }
                                ComicArchive.invalidateManifest(docId)
                            }
                            ComicArchive.removeManifestLock(docId)
                            null
                        }
                        "shelf-group:list" -> db.listShelfGroups()
                        "shelf-group:read-cover" -> db.readShelfGroupCover(args.getString(0), args.getString(1))
                        "shelf-group:reset-cover" -> { db.resetShelfGroupCover(args.getString(0)); null }
                        "shelf-group:create" -> db.createShelfGroup(args.getString(0))
                        "shelf-group:rename" -> db.renameShelfGroup(args.getString(0), args.getString(1))
                        "shelf-group:delete" -> { db.deleteShelfGroup(args.getString(0)); null }
                        "shelf-group:reorder" -> db.reorderShelfGroups(args.getJSONArray(0).let { ids -> (0 until ids.length()).map { ids.getString(it) } })
                        "shelf-group:set-item-groups" -> db.setItemShelfGroups(
                            args.getString(0),
                            args.getJSONArray(1).let { ids -> (0 until ids.length()).map { ids.getString(it) } },
                            args.optString(2, "document")
                        )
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
                        "doc:rename" -> db.renameDocument(args.getString(0), args.getString(1), args.optString(2, "document"))
                        "doc:pdf-index-next-page" -> db.getPdfIndexNextPage(args.getString(0))
                        "doc:pdf-index-append" -> db.appendPdfIndexBatch(args.getString(0), args.getInt(1), args.getJSONArray(2), args.getInt(3))
                        "doc:pdf-outline-context" -> db.getPdfOutlineContext(args.getString(0))
                        "chat:sessions" -> db.listChatSessions(args.getString(0), args.optString(1, "document"))
                        "chat:create" -> db.createChatSession(
                            args.getString(0),
                            if (args.length() > 1 && !args.isNull(1)) args.optString(1) else null,
                            args.optString(2, "document")
                        )
                        "chat:archive" -> {
                            val sessionId = args.getString(0)
                            llmClient.abortSession(sessionId)
                            db.setChatSessionArchived(sessionId, args.getBoolean(1))
                            null
                        }
                        "chat:delete" -> {
                            val sessionId = args.getString(0)
                            llmClient.abortSession(sessionId, false)
                            db.deleteChatSession(sessionId)
                            null
                        }
                        "chat:list" -> db.listChatMessages(args.getString(0))
                        "chat:add" -> db.addChatMessage(args.getJSONObject(0))
                        "chat:clear" -> { db.clearChatMessages(args.getString(0)); null }
                        "chat:start" -> {
                            llmClient.startTutorChat(args.getJSONObject(0), db) { ev ->
                                sendNativeEvent("llm:stream-event", ev.toString())
                            }
                            null
                        }
                        "settings:get" -> settingsStore.getPublicSettings()
                        "settings:save" -> settingsStore.saveSettings(args.getJSONObject(0))
                        "settings:test-llm" -> llmClient.testConnection(args.optJSONObject(0) ?: JSONObject())
                        "settings:fetch-llm-models" -> llmClient.fetchModels(args.optJSONObject(0) ?: JSONObject())
                        "settings:get-data-dir" -> dataRootDir.absolutePath
                        "app:get-version" -> BuildConfig.VERSION_NAME
                        "app:check-updates" -> {
                            val force = args.length() > 0 && !args.isNull(0) && args.optBoolean(0, false)
                            val autoEnabled = settingsStore.getPublicSettings().optBoolean("autoCheckUpdates", true)
                            if (!force && !autoEnabled) {
                                JSONObject().apply {
                                    put("status", "up-to-date")
                                    put("currentVersion", BuildConfig.VERSION_NAME)
                                    put("checkedAt", settingsStore.getPublicSettings().optLong("lastUpdateCheckAt", 0L))
                                    put("skippedByCooldown", true)
                                }
                            } else {
                                val res = llmClient.checkForUpdates(BuildConfig.VERSION_NAME)
                                if (res.optString("status", "") != "error") {
                                    settingsStore.saveSettings(JSONObject().apply {
                                        put("lastUpdateCheckAt", System.currentTimeMillis())
                                    })
                                }
                                res
                            }
                        }
                        "app:get-contributors" -> llmClient.fetchContributors()
                        "app:get-update-state" -> appUpdater.getState()
                        "app:download-update" -> {
                            val assetObj = args.optJSONObject(0) ?: JSONObject()
                            val ver = if (args.length() > 1 && !args.isNull(1)) args.optString(1, "") else ""
                            appUpdater.download(assetObj, ver.ifBlank { null }) { stateObj ->
                                sendNativeEvent("app:update-state", stateObj.toString())
                            }
                        }
                        "app:cancel-update-download" -> {
                            appUpdater.cancelDownload { stateObj ->
                                sendNativeEvent("app:update-state", stateObj.toString())
                            }
                            null
                        }
                        "app:install-update" -> appUpdater.install(this@MainActivity) { stateObj ->
                            sendNativeEvent("app:update-state", stateObj.toString())
                        }
                        "plugin:list" -> pluginStore.listInstalled()
                        "plugin:read-bundle" -> pluginStore.readBundle(args.getString(0))
                        "plugin:read-cover" -> pluginStore.readPluginCover(args.getString(0), args.optBoolean(1, false))
                        "plugin:marketplace-index" -> pluginStore.fetchMarketplaceIndex()
                        "plugin:install-marketplace" -> pluginStore.installFromMarketplace(args.getJSONObject(0))
                        "plugin:install-github" -> pluginStore.installFromGithubRepo(args.getString(0))
                        "plugin:set-enabled" -> pluginStore.setEnabled(args.getString(0), args.getBoolean(1))
                        "plugin:uninstall" -> pluginStore.uninstall(args.getString(0))
                        "plugin:get-config" -> pluginStore.getConfig(args.getString(0))
                        "plugin:save-config" -> { pluginStore.saveConfig(args.getString(0), args.getJSONObject(1)); null }
                        "plugin:http-fetch" -> pluginStore.proxyFetch(args.getString(0), args.getString(1), if (args.length() <= 2 || args.isNull(2)) null else args.optJSONObject(2))
                        "plugin:ai-complete" -> pluginStore.proxyAiComplete(args.getString(0), args.getString(1), if (args.length() <= 2 || args.isNull(2)) null else args.optJSONObject(2), llmClient)
                        "plugin:ai-stream-start" -> pluginStore.proxyAiStreamStart(
                            args.getString(0),
                            args.getString(1),
                            args.getString(2),
                            if (args.length() <= 3 || args.isNull(3)) null else args.optJSONObject(3),
                            llmClient
                        ) { ev ->
                            sendNativeEvent("plugin:ai-stream-event", ev.toString())
                        }
                        "plugin:ai-stream-abort" -> {
                            pluginStore.proxyAiStreamAbort(args.getString(0), llmClient)
                            null
                        }
                        "plugin:check-updates" -> pluginStore.checkPluginUpdates(if (args.length() == 0 || args.isNull(0)) null else args.getString(0))
                        "plugin:update" -> pluginStore.updateInstalledPlugin(args.getString(0))
                        "shell:open-external" -> {
                            val rawUrl = args.getString(0)
                            val parsed = Uri.parse(rawUrl)
                            val internal = parsed.host.equals("appassets.androidplatform.net", ignoreCase = true)
                            if (!internal && parsed.scheme in setOf("http", "https", "mailto")) {
                                runOnUiThread {
                                    try {
                                        startActivity(Intent(Intent.ACTION_VIEW, parsed))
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
                        "llm:stream-abort" -> llmClient.abort(args.getString(0))
                        "doc:get" -> db.getDocument(args.getString(0))
                        "site:list" -> db.listDocSites()
                        "site:get" -> db.getDocSite(args.getString(0))
                        "site:pages" -> db.listSitePages(args.getString(0))
                        "site:nav-trail" -> JSONArray(db.siteNavTrail(args.getString(0), args.getString(1), args.optString(2, "")))
                        "site:nav-children" -> db.siteNavChildren(args.getString(0), if (args.isNull(1)) null else args.getInt(1))
                        "site:neighbors" -> db.siteNeighbors(args.getString(0))
                        "site:search" -> db.searchSiteChunks(args.getString(0), args.getString(1), args.optInt(2, 6))
                        "site:toc-summary" -> db.getSiteTocSummary(args.getString(0), if (args.length() > 1 && !args.isNull(1)) args.optString(1) else null)
                        "site:delete-summary" -> db.getSiteDeleteSummary(args.getString(0))
                        "site:delete" -> {
                            val siteId = args.getString(0)
                            siteAssetCache.cancelSiteCache(siteId)
                            val cleanup = db.deleteSiteRecords(siteId)
                            ioExecutor.execute { db.cleanupSiteFiles(cleanup) }
                            null
                        }
                        "site:cache-assets" -> siteAssetCache.cacheSiteAssets(args.getString(0)) { site ->
                            sendNativeEvent("site:progress", site.toString())
                        }
                        "site:cancel-cache" -> { siteAssetCache.cancelSiteCache(args.getString(0)); null }
                        "plugin:list-site-profiles" -> pluginStore.listEnabledSiteProfiles()
                        "site-http:fetch" -> siteHttpClient.fetch(args.getJSONObject(0))
                        "site-http:cancel" -> { siteHttpClient.cancelTask(args.getString(0)); null }
                        "site-render:page" -> siteRenderHost.render(args.getString(0), args.getJSONObject(1))
                        "site-render:cancel" -> { siteRenderHost.cancelTask(args.getString(0)); null }
                        "site-store:begin" -> {
                            val p = args.getJSONObject(0)
                            db.beginSite(
                                p.getString("root"),
                                p.getString("title"),
                                p.getString("profile"),
                                p.getJSONArray("pages"),
                                p.getJSONArray("entries"),
                                if (p.isNull("scope")) null else p.getString("scope"),
                                p.optBoolean("lazyAssets", false),
                                p.optBoolean("scoped", false)
                            )
                        }
                        "site-store:snapshot" -> db.siteSnapshot(args.getString(0))
                        "site-store:nav-entries" -> db.siteNavEntries(args.getString(0))
                        "site-store:is-lazy" -> db.isSiteLazyAssets(args.getString(0))
                        "site-store:has-asset" -> db.hasSiteAssetFile(args.getString(0), args.getString(1))
                        "site-store:write-asset" -> {
                            db.writeDirectSiteAsset(args.getString(0), args.getString(1), Base64.decode(args.getString(2), Base64.DEFAULT))
                            null
                        }
                        "site-store:publish-initial" -> {
                            val p = args.getJSONObject(0)
                            db.publishInitialPage(
                                p.getString("siteId"),
                                p.getString("docId"),
                                p.getString("html"),
                                p.getString("hash"),
                                p.getJSONArray("chunks"),
                                p.getString("title"),
                                p.getString("inputsJson"),
                                p.getJSONArray("lazyEntries")
                            )
                            null
                        }
                        "site-store:discard-pending" -> { db.discardPendingSitePage(args.getString(0), args.getString(1)); null }
                        "site-store:set-initial-nav" -> {
                            val p = args.getJSONObject(0)
                            db.setInitialNavigation(
                                p.getString("siteId"),
                                p.getJSONArray("positions"),
                                if (p.isNull("entries")) null else p.getJSONArray("entries")
                            )
                            null
                        }
                        "site-store:register-assets" -> { db.registerSiteAssets(args.getString(0), args.getJSONArray(1)); null }
                        "site-store:prune-assets" -> {
                            val arr = args.getJSONArray(1)
                            val live = (0 until arr.length()).map { arr.getString(it) }.toSet()
                            db.pruneSiteAssets(args.getString(0), live)
                            null
                        }
                        "site-store:asset-refs" -> JSONArray(db.siteAssetRefs(args.getString(0), args.getJSONObject(1)))
                        "site-store:stage-start" -> db.startSiteStage(args.getString(0))
                        "site-store:stage-write-asset" -> {
                            db.stageWriteAsset(args.getString(0), args.getString(1), Base64.decode(args.getString(2), Base64.DEFAULT))
                            null
                        }
                        "site-store:stage-write-page" -> db.stageWritePage(
                            args.getString(0), args.getString(1), args.getString(2), args.getString(3), args.getString(4)
                        )
                        "site-store:stage-commit" -> {
                            val p = args.getJSONObject(0)
                            db.commitSiteStage(
                                p.getString("stageId"),
                                p.getString("siteId"),
                                p.getInt("revision"),
                                p.getString("title"),
                                p.getString("changesJson"),
                                p.getString("missingJson"),
                                p.getString("navJson"),
                                if (p.isNull("entriesJson")) null else p.getString("entriesJson"),
                                p.getString("targetsJson"),
                                p.getString("retiredJson"),
                                p.getString("lazyRegistrationsJson"),
                                p.optBoolean("pruneLazy", false)
                            )
                            null
                        }
                        "site-store:stage-abort" -> { db.abortSiteStage(args.getString(0)); null }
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
                    val err = JSONObject().apply {
                        put("message", e.message ?: e.javaClass.simpleName)
                        if (e is SiteHttpException) put("code", e.code)
                    }
                    sendNativeResponse(callId, false, err.toString())
                }
            }
        }
    }

    companion object {
        private val COMIC_ASSET_PATH_RE = Regex("^files/comic/([^/]+)/(\\d+)$")
    }
}
