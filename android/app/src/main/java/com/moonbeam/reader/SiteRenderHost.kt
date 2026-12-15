package com.moonbeam.reader

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Offscreen WebView renderer for L2/L3 `sites:profile` pages, mirroring src/main/sites/siteBrowser.ts.
 * Renders are serialized, the WebView is recycled after 25 renders or 20s idle, and every request and
 * sub-resource passes through the SSRF host check before the page can load it.
 */
class SiteRenderHost(private val activity: Activity, private val http: SiteHttpClient) {
    private data class ActiveRequest(
        val taskId: String,
        val scopeOrigin: String,
        val scopePrefix: String?,
        val explicitLanOrigin: String?
    )

    private inner class Session(val request: ActiveRequest) {
        val loaded = CompletableFuture<Unit>()
        val result = CompletableFuture<String>()
    }

    /** Receives the page-side completion callbacks; async JS results cannot be awaited via evaluateJavascript. */
    private inner class RenderBridge(private val session: Session) {
        @JavascriptInterface
        fun done(json: String) {
            session.result.complete(json)
        }

        @JavascriptInterface
        fun err(message: String) {
            session.result.completeExceptionally(IOException(message))
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val coordinator = Executors.newSingleThreadExecutor()
    private val cancelledTasks = SiteHttpClient.newBoundedTaskSet()
    private val hostSafety = ConcurrentHashMap<String, Boolean>()

    @Volatile private var activeReq: ActiveRequest? = null
    @Volatile private var session: Session? = null

    // The WebView and the render counter are touched only on the main thread.
    private var webView: WebView? = null
    private var renderCount = 0
    private val idleRecycle = Runnable { recycleWebView() }

    private val client = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
            val req = activeReq ?: return forbidden()
            val uri = request?.url ?: return forbidden()
            val scheme = uri.scheme?.lowercase()
            if (scheme == "data" || scheme == "blob") return if (request.isForMainFrame) forbidden() else null
            if (scheme != "http" && scheme != "https") return forbidden()
            if (uri.userInfo != null) return forbidden()
            val url = try {
                URL(uri.toString())
            } catch (_: Exception) {
                return forbidden()
            }
            if (request.isForMainFrame) {
                if (SiteHttpClient.originKey(url) != req.scopeOrigin) return forbidden()
                val prefix = req.scopePrefix
                if (prefix != null && !url.path.startsWith(prefix)) return forbidden()
            }
            val safe = hostSafety.getOrPut("${url.host}|${req.explicitLanOrigin.orEmpty()}") {
                SiteHttpClient.isHostSafe(url, req.explicitLanOrigin)
            }
            return if (safe) null else forbidden()
        }

        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
            val req = activeReq ?: return true
            val url = request?.url?.toString() ?: return true
            val parsed = try {
                URL(url)
            } catch (_: Exception) {
                return true
            }
            return SiteHttpClient.originKey(parsed) != req.scopeOrigin
        }

        override fun onPageFinished(view: WebView?, url: String?) {
            session?.loaded?.complete(Unit)
        }

        override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: android.webkit.WebResourceError?) {
            if (request?.isForMainFrame == true) {
                session?.loaded?.completeExceptionally(IOException(error?.description?.toString() ?: "页面加载失败"))
            }
        }

        override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: WebResourceResponse?) {
            if (request?.isForMainFrame != true) return
            val code = errorResponse?.statusCode ?: 0
            when {
                code == 404 || code == 410 -> session?.loaded?.completeExceptionally(SiteHttpException("ENOENT", "页面不存在"))
                code >= 400 -> session?.loaded?.completeExceptionally(IOException("HTTP $code"))
            }
        }
    }

    /** Blocking entry point for `site-render:page`; call from a background thread. */
    fun render(taskId: String, req: JSONObject): JSONObject {
        val future = coordinator.submit(Callable { renderOnce(taskId, req) })
        return try {
            future.get(RENDER_TIMEOUT_MS * 2, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            future.cancel(true)
            cancelTask(taskId)
            throw IOException("渲染超时")
        } catch (error: ExecutionException) {
            throw error.cause ?: error
        }
    }

    private fun renderOnce(taskId: String, req: JSONObject): JSONObject {
        if (cancelledTasks.contains(taskId)) throw IOException("已取消渲染")
        val url = URL(req.getString("url"))
        val scopeOrigin = req.getString("scopeOrigin").lowercase()
        val scopePrefix = req.optString("scopePrefix", "").ifBlank { null }
        val explicitLanOrigin = req.optString("explicitLanOrigin", "").ifBlank { null }
        if (SiteHttpClient.originKey(url) != scopeOrigin) throw IOException("浏览器渲染跳转到允许来源之外")
        if (!SiteHttpClient.isHostSafe(url, explicitLanOrigin)) throw IOException("渲染地址不在允许的范围内")
        val readySelector = req.optString("readySelector", "").ifBlank { null }
        val expandSelector = req.optString("expandSelector", "").ifBlank { null }
        val settleMs = req.optInt("settleMs", 250).coerceIn(50, 3000)

        hostSafety.clear()
        val request = ActiveRequest(taskId, scopeOrigin, scopePrefix, explicitLanOrigin)
        val current = Session(request)
        try {
            runOnMain {
                val view = ensureWebView()
                view.removeJavascriptInterface(BRIDGE_NAME)
                view.addJavascriptInterface(RenderBridge(current), BRIDGE_NAME)
                session = current
                activeReq = request
                view.loadUrl(url.toString())
            }
            if (cancelledTasks.contains(taskId)) throw IOException("已取消渲染")
            current.loaded.get(RENDER_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            runOnMain { webView?.evaluateJavascript(buildScript(readySelector, expandSelector, settleMs), null) }
            val payload = JSONObject(current.result.get(RENDER_TIMEOUT_MS, TimeUnit.MILLISECONDS))
            val finalUrl = payload.getString("finalUrl")
            if (SiteHttpClient.originKey(URL(finalUrl)) != scopeOrigin) throw IOException("浏览器渲染跳转到允许来源之外")
            return JSONObject().put("html", payload.getString("html")).put("finalUrl", finalUrl)
        } catch (error: ExecutionException) {
            throw error.cause ?: error
        } catch (_: TimeoutException) {
            throw IOException("渲染超时")
        } finally {
            if (session === current) session = null
            if (activeReq === request) activeReq = null
            // renderCount is owned by the main thread; the post keeps it there without blocking the coordinator.
            main.post {
                renderCount++
                if (renderCount >= RECYCLE_AFTER_RENDERS) {
                    recycleWebView()
                } else {
                    main.removeCallbacks(idleRecycle)
                    main.postDelayed(idleRecycle, IDLE_CLOSE_MS)
                }
            }
        }
    }

    fun cancelTask(taskId: String) {
        cancelledTasks.add(taskId)
        val current = session
        if (current != null && current.request.taskId == taskId) {
            current.loaded.completeExceptionally(IOException("已取消渲染"))
            current.result.completeExceptionally(IOException("已取消渲染"))
        }
    }

    fun dispose() {
        coordinator.shutdownNow()
        runOnMain { recycleWebView() }
    }

    private fun forbidden(): WebResourceResponse =
        WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun ensureWebView(): WebView {
        webView?.let { return it }
        val view = WebView(activity)
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            databaseEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
            setSupportMultipleWindows(false)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.webViewClient = client
        view.measure(
            android.view.View.MeasureSpec.makeMeasureSpec(RENDER_WIDTH, android.view.View.MeasureSpec.EXACTLY),
            android.view.View.MeasureSpec.makeMeasureSpec(RENDER_HEIGHT, android.view.View.MeasureSpec.EXACTLY)
        )
        view.layout(0, 0, RENDER_WIDTH, RENDER_HEIGHT)
        webView = view
        return view
    }

    private fun recycleWebView() {
        main.removeCallbacks(idleRecycle)
        renderCount = 0
        webView?.let {
            it.stopLoading()
            it.webViewClient = WebViewClient()
            it.destroy()
        }
        webView = null
    }

    private fun runOnMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
            return
        }
        val latch = CountDownLatch(1)
        var failure: Throwable? = null
        main.post {
            try {
                block()
            } catch (error: Throwable) {
                failure = error
            } finally {
                latch.countDown()
            }
        }
        if (!latch.await(RENDER_TIMEOUT_MS, TimeUnit.MILLISECONDS)) throw IOException("渲染器无响应")
        failure?.let { throw it }
    }

    private fun quoteOrNull(value: String?): String = if (value == null) "null" else JSONObject.quote(value)

    private fun buildScript(readySelector: String?, expandSelector: String?, settleMs: Int): String = """
        window.__MB_RENDER_DONE__ = function (s) { $BRIDGE_NAME.done(s); };
        window.__MB_RENDER_ERR__ = function (m) { $BRIDGE_NAME.err(String(m)); };
        (async () => {
          try {
            const readySel = ${quoteOrNull(readySelector)};
            const expandSel = ${quoteOrNull(expandSelector)};
            const settleMs = $settleMs;
            const deadline = Date.now() + 4500;
            let lastText = '';
            let stableAt = Date.now();
            while (Date.now() < deadline) {
              const readyOk = !readySel || Boolean(document.querySelector(readySel));
              const text = (document.body?.innerText || '').trim();
              if (text !== lastText) {
                lastText = text;
                stableAt = Date.now();
              }
              if (readyOk && Date.now() - stableAt >= settleMs && text.length > 0) break;
              await new Promise(r => setTimeout(r, 80));
            }
            if (expandSel) {
              let clicks = 0;
              for (const el of document.querySelectorAll(expandSel)) {
                if (++clicks > 40) break;
                if (el instanceof HTMLElement) el.click();
              }
              if (clicks > 0) await new Promise(r => setTimeout(r, 200));
            }
            window.__MB_RENDER_DONE__(JSON.stringify({
              html: document.documentElement ? document.documentElement.outerHTML : '',
              finalUrl: location.href,
            }));
          } catch (e) {
            window.__MB_RENDER_ERR__(e && e.message ? e.message : String(e));
          }
        })();
    """.trimIndent()

    companion object {
        private const val BRIDGE_NAME = "MBRender"
        private const val RENDER_TIMEOUT_MS = 15_000L
        private const val RECYCLE_AFTER_RENDERS = 25
        private const val IDLE_CLOSE_MS = 20_000L
        private const val RENDER_WIDTH = 1280
        private const val RENDER_HEIGHT = 900
    }
}
