package com.moonbeam.reader

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Offline image cache for DocSite assets, mirroring src/main/sites/siteAssetCache.ts: concurrent requests for the
 * same asset share one fetch, bytes are validated by magic number, and permanent failures are remembered.
 */
class SiteAssetCache(
    private val db: LibraryDatabase,
    private val http: SiteHttpClient,
    private val filesDir: File
) {
    data class CachedAsset(val bytes: ByteArray, val mime: String)

    private val inflight = ConcurrentHashMap<String, CompletableFuture<CachedAsset?>>()
    private data class ActiveCache(val cancelled: AtomicBoolean, val taskId: String)

    private val activeCaches = ConcurrentHashMap<String, ActiveCache>()

    fun fetchAssetOnDemand(siteId: String, stored: String): CachedAsset? = fetchDeduplicated(siteId, stored, "asset:$siteId")

    private fun fetchDeduplicated(siteId: String, stored: String, taskId: String): CachedAsset? {
        val key = "$siteId:$stored"
        val future = CompletableFuture<CachedAsset?>()
        val existing = inflight.putIfAbsent(key, future)
        if (existing != null) {
            return try {
                existing.get()
            } catch (_: ExecutionException) {
                null
            }
        }
        return try {
            val result = loadAsset(siteId, stored, taskId)
            future.complete(result)
            result
        } catch (error: Exception) {
            future.complete(null)
            throw error
        } finally {
            inflight.remove(key, future)
        }
    }

    private fun assetFile(siteId: String, stored: String): File? {
        val file = File(filesDir, "site-$siteId-assets/$stored")
        val base = filesDir.canonicalFile.toPath()
        return if (file.canonicalFile.toPath().startsWith(base)) file else null
    }

    private fun loadAsset(siteId: String, stored: String, taskId: String): CachedAsset? {
        val row = db.getSiteAsset(siteId, stored) ?: return null
        if (row.optInt("cached") == 2) return null
        val dest = assetFile(siteId, stored) ?: return null
        if (dest.isFile) {
            val bytes = dest.readBytes()
            return CachedAsset(bytes, SiteHttpClient.detectImageMime(bytes) ?: "application/octet-stream")
        }
        val kind = SiteHttpClient.optNonBlankString(row, "kind") ?: "external"
        val remoteUrl = row.getString("remoteUrl")
        val req = JSONObject()
            .put("taskId", taskId)
            .put("url", remoteUrl)
            .put("maxBytes", 8 * 1024 * 1024)
        if (kind != "external") {
            req.put("explicitLanOrigin", SiteHttpClient.originKey(URL(row.getString("siteRoot"))))
        }
        val res = try {
            http.fetch(req)
        } catch (error: SiteHttpException) {
            if (error.code == "ERR_UNSAFE_HOST") db.markSiteAssetUnavailable(siteId, stored)
            return null
        }
        val status = res.optInt("status")
        if (status == 404 || status == 410) {
            db.markSiteAssetUnavailable(siteId, stored)
            return null
        }
        if (status !in 200..299 || res.isNull("bytesBase64")) return null
        val bytes = Base64.decode(res.getString("bytesBase64"), Base64.DEFAULT)
        val contentType = SiteHttpClient.optNonBlankString(res, "contentType").orEmpty().lowercase(Locale.ROOT)
        val mime = SiteHttpClient.detectImageMime(bytes)
        val typeAccepted = contentType.isEmpty() || contentType.startsWith("image/") || contentType == "application/octet-stream"
        if (mime == null || !typeAccepted) {
            db.markSiteAssetUnavailable(siteId, stored)
            return null
        }
        dest.parentFile?.mkdirs()
        val temp = File(dest.parentFile, "$stored.${UUID.randomUUID()}.tmp")
        try {
            temp.writeBytes(bytes)
            if (!dest.exists()) temp.renameTo(dest)
        } finally {
            if (temp.exists()) temp.delete()
        }
        db.markSiteAssetCached(siteId, stored, mime, SiteHttpClient.optNonBlankString(res, "stamp").orEmpty())
        return CachedAsset(bytes, mime)
    }

    /**
     * Batch offline cache. Runs on a bounded pool, emits site snapshots at most every 250ms, and returns
     * `{ site, cached, failed, remaining, cancelled }` (SiteCacheResult in src/shared/types.ts).
     */
    fun cacheSiteAssets(siteId: String, onProgress: (JSONObject) -> Unit): JSONObject {
        // A unique task id per run: resuming after a pause must not inherit the previous run's cancellation.
        val active = ActiveCache(AtomicBoolean(false), "cache:$siteId:${UUID.randomUUID()}")
        activeCaches.put(siteId, active)?.let { previous ->
            previous.cancelled.set(true)
            http.cancelTask(previous.taskId)
        }
        val cancel = active.cancelled
        val pending = db.listPendingSiteAssets(siteId)
        val cached = AtomicInteger(0)
        val failed = AtomicInteger(0)
        val lastEmit = AtomicLong(0)
        fun emit(force: Boolean) {
            val now = System.currentTimeMillis()
            if (!force && now - lastEmit.get() < 250) return
            lastEmit.set(now)
            db.getDocSite(siteId)?.let(onProgress)
        }
        val pool = Executors.newFixedThreadPool(CACHE_CONCURRENCY)
        try {
            val futures = mutableListOf<Future<*>>()
            for (i in 0 until pending.length()) {
                val stored = pending.getJSONObject(i).getString("stored")
                futures.add(pool.submit {
                    if (cancel.get()) return@submit
                    val result = fetchDeduplicated(siteId, stored, active.taskId)
                    if (result != null) cached.incrementAndGet() else if (!cancel.get()) failed.incrementAndGet()
                    emit(false)
                })
            }
            for (future in futures) {
                try {
                    future.get()
                } catch (_: ExecutionException) {
                    failed.incrementAndGet()
                }
            }
        } finally {
            pool.shutdownNow()
            activeCaches.remove(siteId, active)
            http.clearTask(active.taskId)
        }
        emit(true)
        return JSONObject()
            .put("site", db.getDocSite(siteId) ?: JSONObject.NULL)
            .put("cached", cached.get())
            .put("failed", failed.get())
            .put("remaining", db.listPendingSiteAssets(siteId).length())
            .put("cancelled", cancel.get())
    }

    fun cancelSiteCache(siteId: String) {
        val active = activeCaches[siteId] ?: return
        active.cancelled.set(true)
        http.cancelTask(active.taskId)
    }

    companion object {
        private const val CACHE_CONCURRENCY = 6
    }
}
