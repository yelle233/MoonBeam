package com.moonbeam.reader

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * In-app APK updater for Android (#73): streams APK download into app cache,
 * verifies SHA-256 and package archive metadata, and hands off to the system
 * PackageInstaller via FileProvider.
 */
class AppUpdater(private val context: Context) {

    private val allowedDownloadPrefix = "https://github.com/yelle233/MoonBeam/releases/download/"
    private val safeNameRegex = Regex("^[A-Za-z0-9._-]{1,160}\\.apk$", RegexOption.IGNORE_CASE)
    private val sha256Regex = Regex("^[0-9a-f]{64}$", RegexOption.IGNORE_CASE)

    private val lock = Any()
    private val cancelFlag = AtomicBoolean(false)
    @Volatile
    private var activeConnection: HttpURLConnection? = null
    @Volatile
    private var state: JSONObject = initialState()

    private fun initialState(): JSONObject = JSONObject().apply {
        put("phase", "idle")
        put("downloadedBytes", 0L)
        put("totalBytes", 0L)
        put("bytesPerSecond", 0L)
        put("percent", 0)
    }

    fun getState(): JSONObject = synchronized(lock) { JSONObject(state.toString()) }

    private fun updateState(next: JSONObject, onEvent: (JSONObject) -> Unit): JSONObject {
        val copy = JSONObject(next.toString())
        synchronized(lock) {
            state = copy
        }
        onEvent(JSONObject(copy.toString()))
        return JSONObject(copy.toString())
    }

    fun cancelDownload(onEvent: (JSONObject) -> Unit) {
        cancelFlag.set(true)
        try {
            activeConnection?.disconnect()
        } catch (_: Exception) {}
        activeConnection = null
        val curPhase = getState().optString("phase", "idle")
        if (curPhase == "downloading" || curPhase == "verifying") {
            updateState(initialState(), onEvent)
        }
    }

    fun download(asset: JSONObject, version: String?, onEvent: (JSONObject) -> Unit): JSONObject {
        val current = getState()
        val curPhase = current.optString("phase", "idle")
        if (curPhase == "downloading" || curPhase == "installing") {
            return current
        }

        val rawName = asset.optString("name", "").trim()
        val rawUrl = asset.optString("url", "").trim()
        val expectedSize = asset.optLong("size", 0L)
        val rawSha = asset.optString("sha256", "").trim().lowercase()
        val expectedSha = if (sha256Regex.matches(rawSha)) rawSha else ""

        if (rawName.contains("..") || !safeNameRegex.matches(rawName) || !rawUrl.startsWith(allowedDownloadPrefix)) {
            return updateState(
                JSONObject().apply {
                    put("phase", "error")
                    if (!version.isNullOrBlank()) put("version", version)
                    put("assetName", rawName)
                    put("assetUrl", rawUrl)
                    put("downloadedBytes", 0L)
                    put("totalBytes", expectedSize)
                    put("bytesPerSecond", 0L)
                    put("percent", 0)
                    put("error", "更新下载地址或文件名校验未通过，请前往 GitHub Releases 手动下载。")
                    put("canRetry", false)
                    put("needsManualInstall", true)
                },
                onEvent
            )
        }

        val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
        val targetFile = File(updatesDir, rawName)
        val partFile = File(updatesDir, "$rawName.part")

        // Reuse an already-downloaded verified APK if available.
        if (targetFile.isFile && targetFile.length() > 0L) {
            val sizeOk = expectedSize <= 0L || targetFile.length() == expectedSize
            val shaOk = expectedSha.isEmpty() || computeFileSha256(targetFile).equals(expectedSha, ignoreCase = true)
            if (sizeOk && shaOk && verifyApkPackageName(targetFile)) {
                return updateState(
                    JSONObject().apply {
                        put("phase", "ready")
                        if (!version.isNullOrBlank()) put("version", version)
                        put("assetName", rawName)
                        put("assetUrl", rawUrl)
                        put("filePath", targetFile.absolutePath)
                        put("downloadedBytes", targetFile.length())
                        put("totalBytes", targetFile.length())
                        put("bytesPerSecond", 0L)
                        put("percent", 100)
                    },
                    onEvent
                )
            }
            targetFile.delete()
        }

        cancelFlag.set(false)
        updateState(
            JSONObject().apply {
                put("phase", "downloading")
                if (!version.isNullOrBlank()) put("version", version)
                put("assetName", rawName)
                put("assetUrl", rawUrl)
                put("downloadedBytes", 0L)
                put("totalBytes", expectedSize)
                put("bytesPerSecond", 0L)
                put("percent", 0)
            },
            onEvent
        )

        var conn: HttpURLConnection? = null
        return try {
            conn = openFollowingRedirects(rawUrl)
            activeConnection = conn
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("下载请求失败 (HTTP $code)")
            }

            val headerLen = conn.contentLengthLong
            val totalBytes = if (headerLen > 0L) headerLen else expectedSize
            if (partFile.exists()) partFile.delete()

            val digest = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            val startedAt = System.currentTimeMillis()
            var lastEmitAt = 0L

            conn.inputStream.use { input ->
                FileOutputStream(partFile).use { output ->
                    val buf = ByteArray(32 * 1024)
                    while (true) {
                        if (cancelFlag.get()) {
                            throw InterruptedException("canceled")
                        }
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        digest.update(buf, 0, read)
                        downloaded += read
                        val now = System.currentTimeMillis()
                        if (now - lastEmitAt >= 150L || (totalBytes > 0L && downloaded >= totalBytes)) {
                            lastEmitAt = now
                            val elapsedSec = max(0.1, (now - startedAt) / 1000.0)
                            val bps = (downloaded / elapsedSec).roundToInt().toLong()
                            val pct = if (totalBytes > 0L) {
                                min(99, ((downloaded * 100.0) / totalBytes).roundToInt())
                            } else {
                                0
                            }
                            updateState(
                                JSONObject().apply {
                                    put("phase", "downloading")
                                    if (!version.isNullOrBlank()) put("version", version)
                                    put("assetName", rawName)
                                    put("assetUrl", rawUrl)
                                    put("downloadedBytes", downloaded)
                                    put("totalBytes", totalBytes)
                                    put("bytesPerSecond", bps)
                                    put("percent", pct)
                                },
                                onEvent
                            )
                        }
                    }
                    output.flush()
                }
            }

            if (cancelFlag.get()) {
                partFile.delete()
                return updateState(initialState(), onEvent)
            }

            updateState(
                JSONObject().apply {
                    put("phase", "verifying")
                    if (!version.isNullOrBlank()) put("version", version)
                    put("assetName", rawName)
                    put("assetUrl", rawUrl)
                    put("downloadedBytes", downloaded)
                    put("totalBytes", if (totalBytes > 0L) totalBytes else downloaded)
                    put("bytesPerSecond", 0L)
                    put("percent", 100)
                },
                onEvent
            )

            if (expectedSha.isNotEmpty()) {
                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                if (!actualSha.equals(expectedSha, ignoreCase = true)) {
                    partFile.delete()
                    return updateState(
                        JSONObject().apply {
                            put("phase", "error")
                            if (!version.isNullOrBlank()) put("version", version)
                            put("assetName", rawName)
                            put("assetUrl", rawUrl)
                            put("downloadedBytes", downloaded)
                            put("totalBytes", if (totalBytes > 0L) totalBytes else downloaded)
                            put("bytesPerSecond", 0L)
                            put("percent", 0)
                            put("error", "APK SHA-256 校验失败，文件可能已损坏，请重试或前往发布页下载。")
                            put("canRetry", true)
                        },
                        onEvent
                    )
                }
            }

            if (!verifyApkPackageName(partFile)) {
                partFile.delete()
                return updateState(
                    JSONObject().apply {
                        put("phase", "error")
                        if (!version.isNullOrBlank()) put("version", version)
                        put("assetName", rawName)
                        put("assetUrl", rawUrl)
                        put("downloadedBytes", downloaded)
                        put("totalBytes", if (totalBytes > 0L) totalBytes else downloaded)
                        put("bytesPerSecond", 0L)
                        put("percent", 0)
                        put("error", "下载的安装包包名校验未通过，已中止安装。")
                        put("canRetry", true)
                    },
                    onEvent
                )
            }

            if (targetFile.exists()) targetFile.delete()
            if (!partFile.renameTo(targetFile)) {
                partFile.copyTo(targetFile, overwrite = true)
                partFile.delete()
            }

            // Clean up any older cached APKs in updatesDir
            updatesDir.listFiles()?.forEach { f ->
                if (f.isFile && f.name != targetFile.name) {
                    f.delete()
                }
            }

            updateState(
                JSONObject().apply {
                    put("phase", "ready")
                    if (!version.isNullOrBlank()) put("version", version)
                    put("assetName", rawName)
                    put("assetUrl", rawUrl)
                    put("filePath", targetFile.absolutePath)
                    put("downloadedBytes", downloaded)
                    put("totalBytes", if (totalBytes > 0L) totalBytes else downloaded)
                    put("bytesPerSecond", 0L)
                    put("percent", 100)
                },
                onEvent
            )
        } catch (e: Exception) {
            partFile.delete()
            if (cancelFlag.get()) {
                updateState(initialState(), onEvent)
            } else {
                updateState(
                    JSONObject().apply {
                        put("phase", "error")
                        if (!version.isNullOrBlank()) put("version", version)
                        put("assetName", rawName)
                        put("assetUrl", rawUrl)
                        put("downloadedBytes", getState().optLong("downloadedBytes", 0L))
                        put("totalBytes", getState().optLong("totalBytes", expectedSize))
                        put("bytesPerSecond", 0L)
                        put("percent", 0)
                        put("error", "下载更新失败：${e.message ?: e.javaClass.simpleName}")
                        put("canRetry", true)
                    },
                    onEvent
                )
            }
        } finally {
            activeConnection = null
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    fun install(activity: Activity, onEvent: (JSONObject) -> Unit): JSONObject {
        val current = getState()
        val filePath = current.optString("filePath", "")
        if (current.optString("phase") != "ready" || filePath.isBlank()) {
            return JSONObject().apply {
                put("ok", false)
                put("message", "尚未准备好已校验的 APK 安装包，请先下载。")
            }
        }
        val apkFile = File(filePath)
        if (!apkFile.isFile) {
            updateState(initialState(), onEvent)
            return JSONObject().apply {
                put("ok", false)
                put("message", "缓存的 APK 文件已失效，请重新下载。")
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            activity.runOnUiThread {
                try {
                    val intent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${context.packageName}")
                    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    activity.startActivity(intent)
                } catch (_: Exception) {}
            }
            return JSONObject().apply {
                put("ok", false)
                put("needsPermissionSettings", true)
                put("message", "请先在系统设置中开启「允许安装未知应用」，返回后再次点击「立即安装更新」。")
            }
        }

        return try {
            val contentUri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                apkFile
            )
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.runOnUiThread {
                activity.startActivity(installIntent)
            }
            JSONObject().apply {
                put("ok", true)
                put("message", "已唤起系统安装器，请确认完成覆盖升级。")
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("needsManualInstall", true)
                put("message", "唤起系统安装器失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    private fun openFollowingRedirects(startUrl: String): HttpURLConnection {
        var currentUrl = startUrl
        for (hops in 0 until 6) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                instanceFollowRedirects = false
                connectTimeout = 15_000
                readTimeout = 30_000
                setRequestProperty("User-Agent", "MoonBeam-Android/${BuildConfig.VERSION_NAME}")
            }
            val code = conn.responseCode
            if (code in setOf(301, 302, 303, 307, 308)) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (loc.isNullOrBlank()) throw IllegalStateException("重定向地址为空")
                val resolved = URL(URL(currentUrl), loc).toString()
                if (!resolved.startsWith("https://")) {
                    throw IllegalStateException("拒绝非 HTTPS 下载重定向")
                }
                currentUrl = resolved
                continue
            }
            return conn
        }
        throw IllegalStateException("下载重定向次数过多")
    }

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(32 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    @Suppress("DEPRECATION")
    private fun verifyApkPackageName(apkFile: File): Boolean {
        return try {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageArchiveInfo(
                    apkFile.absolutePath,
                    PackageManager.PackageInfoFlags.of(0)
                )
            } else {
                context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, 0)
            }
            info?.packageName == context.packageName
        } catch (_: Exception) {
            false
        }
    }
}
