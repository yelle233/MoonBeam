package com.moonbeam.reader

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.util.Locale
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Manages per-source comic authentication credentials in `<rootDir>/plugins/comic-source-auth.json`
 * with AndroidKeyStore AES/GCM encryption (`ks:` / `b64:` fallback), mirroring `src/main/comicAuthStore.ts`.
 * Plaintext secrets are native-only (`getAuth`) and are never exposed to the WebView UI (`getAuthMeta`).
 */
class ComicAuthStore(rootDir: File) {
    private val file = File(File(rootDir, "plugins").apply { mkdirs() }, AUTH_FILE_NAME)

    private fun getOrCreateAesKey(): SecretKey? {
        return try {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
            if (existing != null) return existing
            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            gen.init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            )
            gen.generateKey()
        } catch (_: Exception) {
            null
        }
    }

    private fun encryptSecret(plain: String): String {
        if (plain.isEmpty()) return ""
        val key = getOrCreateAesKey()
        if (key != null) {
            try {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, key)
                val iv = cipher.iv
                val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
                val combined = ByteArray(iv.size + ct.size)
                System.arraycopy(iv, 0, combined, 0, iv.size)
                System.arraycopy(ct, 0, combined, iv.size, ct.size)
                return "ks:" + Base64.encodeToString(combined, Base64.NO_WRAP)
            } catch (_: Exception) {
                // fallback below
            }
        }
        return "b64:" + Base64.encodeToString(plain.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
    }

    private fun decryptSecret(stored: String?): String {
        if (stored.isNullOrEmpty()) return ""
        return try {
            when {
                stored.startsWith("ks:") -> {
                    val key = getOrCreateAesKey() ?: return ""
                    val combined = Base64.decode(stored.removePrefix("ks:"), Base64.NO_WRAP)
                    if (combined.size <= 12) return ""
                    val iv = combined.copyOfRange(0, 12)
                    val ct = combined.copyOfRange(12, combined.size)
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
                    String(cipher.doFinal(ct), Charsets.UTF_8)
                }
                stored.startsWith("b64:") -> {
                    String(Base64.decode(stored.removePrefix("b64:"), Base64.NO_WRAP), Charsets.UTF_8)
                }
                else -> ""
            }
        } catch (_: Exception) {
            ""
        }
    }

    private fun readMap(): LinkedHashMap<String, LinkedHashMap<String, String>> {
        val out = LinkedHashMap<String, LinkedHashMap<String, String>>()
        if (!file.exists() || !file.isFile) return out
        return try {
            val raw = JSONObject(file.readText(Charsets.UTF_8))
            val sourceKeys = raw.keys()
            while (sourceKeys.hasNext()) {
                val sourceId = sourceKeys.next()
                if (sourceId.isBlank() || sourceId in FORBIDDEN_KEYS) continue
                val entryObj = raw.optJSONObject(sourceId) ?: continue
                val cleanEntry = LinkedHashMap<String, String>()
                val fieldKeys = entryObj.keys()
                while (fieldKeys.hasNext()) {
                    val k = fieldKeys.next()
                    if (k.isBlank() || k in FORBIDDEN_KEYS || entryObj.isNull(k)) continue
                    val v = entryObj.opt(k) as? String ?: continue
                    cleanEntry[k] = v
                }
                if (cleanEntry.isNotEmpty()) {
                    out[sourceId] = cleanEntry
                }
            }
            out
        } catch (_: Exception) {
            LinkedHashMap()
        }
    }

    private fun writeMapAtomic(map: Map<String, Map<String, String>>) {
        val parent = file.parentFile ?: throw IllegalStateException("无效的认证存储目录")
        parent.mkdirs()
        val rootJson = JSONObject()
        for ((sourceId, entry) in map) {
            if (entry.isEmpty()) continue
            val entryJson = JSONObject()
            for ((k, v) in entry) {
                entryJson.put(k, v)
            }
            rootJson.put(sourceId, entryJson)
        }
        val tmp = File(parent, "${file.name}.${UUID.randomUUID()}.tmp")
        var moved = false
        try {
            tmp.writeText(rootJson.toString(2), Charsets.UTF_8)
            if (tmp.renameTo(file)) {
                moved = true
            } else {
                tmp.copyTo(file, overwrite = true)
                moved = true
                tmp.delete()
            }
        } finally {
            if (!moved) {
                runCatching { tmp.delete() }
            }
        }
    }

    /** Returns only configured credential key names for `sourceId`; never returns plaintext values. */
    @Synchronized
    fun getAuthMeta(sourceId: String): JSONObject {
        val cleanId = sourceId.trim()
        val keysArr = JSONArray()
        if (cleanId.isNotEmpty() && cleanId !in FORBIDDEN_KEYS) {
            val decrypted = getAuth(cleanId)
            for (k in decrypted.keys) {
                keysArr.put(k)
            }
        }
        return JSONObject().apply {
            put("sourceId", cleanId)
            put("configuredKeys", keysArr)
        }
    }

    /** Native-only accessor returning decrypted credentials for `sourceId`. */
    @Synchronized
    fun getAuth(sourceId: String): Map<String, String> {
        val cleanId = sourceId.trim()
        if (cleanId.isEmpty() || cleanId in FORBIDDEN_KEYS) return emptyMap()
        val map = readMap()
        val entry = map[cleanId] ?: return emptyMap()
        val result = LinkedHashMap<String, String>()
        for ((key, encoded) in entry) {
            val plain = decryptSecret(encoded)
            if (plain.isNotEmpty()) {
                result[key] = plain
            }
        }
        return result
    }

    /** Updates or deletes credential keys for `sourceId` (empty/whitespace values delete the key). */
    @Synchronized
    fun saveAuth(sourceId: String, values: JSONObject): JSONObject {
        val cleanId = sourceId.trim()
        if (cleanId.isEmpty() || cleanId in FORBIDDEN_KEYS) {
            throw IllegalArgumentException("无效的漫画图源 ID")
        }
        val map = readMap()
        val nextEntry = LinkedHashMap<String, String>(map[cleanId] ?: emptyMap())

        val keys = values.keys()
        while (keys.hasNext()) {
            val rawKey = keys.next()
            val key = rawKey.trim()
            if (key.isEmpty() || key in FORBIDDEN_KEYS) continue
            val rawVal = if (values.isNull(rawKey)) null else values.opt(rawKey) as? String
            if (rawVal == null || rawVal.trim().isEmpty()) {
                nextEntry.remove(key)
            } else {
                nextEntry[key] = encryptSecret(rawVal)
            }
        }

        if (nextEntry.isEmpty()) {
            map.remove(cleanId)
        } else {
            map[cleanId] = nextEntry
        }

        writeMapAtomic(map)
        return getAuthMeta(cleanId)
    }

    companion object {
        private const val AUTH_FILE_NAME = "comic-source-auth.json"
        private const val KEY_ALIAS = "moonbeam_comic_auth_aes_v1"
        private val FORBIDDEN_KEYS = setOf("__proto__", "constructor", "prototype")
        private val AUTH_SCHEME_RE = Regex("^(?:Bearer|Basic|ApiKey)\\s+", RegexOption.IGNORE_CASE)
        private val CRLF_RE = Regex("[\\r\\n]+")
        private val BAD_HEADER_NAME_RE = Regex("[\\r\\n:]")
        private val CUSTOM_HEADER_NAME_RE = Regex("""^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$""")
        private val BLOCKED_CUSTOM_HEADERS = setOf(
            "host", "content-length", "transfer-encoding", "connection", "keep-alive",
            "proxy-authorization", "proxy-authenticate", "te", "trailer", "upgrade", "via", "accept-encoding"
        )

        private fun applyCustomHeadersJson(out: MutableMap<String, String>, raw: String?) {
            if (raw.isNullOrBlank()) return
            val obj = try { JSONObject(raw) } catch (_: Exception) { return }
            val keys = obj.keys()
            while (keys.hasNext()) {
                val name = keys.next()
                val value = obj.opt(name) as? String ?: continue
                if (!CUSTOM_HEADER_NAME_RE.matches(name) || BLOCKED_CUSTOM_HEADERS.contains(name.lowercase(Locale.ROOT))) continue
                val cleaned = sanitizeHeaderValue(value)
                if (cleaned.isNotEmpty()) out[name] = cleaned
            }
        }

        private fun sanitizeHeaderValue(value: String): String =
            value.replace(CRLF_RE, " ").trim()

        /**
         * Builds HTTP auth headers matching `buildAuthHeaders` in `src/shared/comics/builtinSources.ts`.
         */
        fun buildAuthHeaders(auth: Map<String, String>): Map<String, String> {
            val out = LinkedHashMap<String, String>()
            val authorization = auth["authorization"]?.trim().orEmpty()
            val apiKey = (auth["apiKey"]?.takeIf { it.isNotBlank() } ?: auth["token"] ?: "").trim()
            val username = auth["username"] ?: ""
            val password = auth["password"] ?: ""

            val authMode = auth["authMode"]?.trim().orEmpty()
            when {
                authMode == "none" -> Unit
                authorization.isNotEmpty() -> {
                    out["Authorization"] = sanitizeHeaderValue(authorization)
                }
                apiKey.isNotEmpty() -> {
                    val clean = sanitizeHeaderValue(apiKey)
                    out["Authorization"] = if (AUTH_SCHEME_RE.containsMatchIn(clean)) clean else "Bearer $clean"
                }
                authMode != "ui_login" && (username.isNotEmpty() || password.isNotEmpty()) -> {
                    val encoded = Base64.encodeToString(
                        "$username:$password".toByteArray(Charsets.UTF_8),
                        Base64.NO_WRAP
                    )
                    out["Authorization"] = "Basic $encoded"
                }
            }

            val xApiKey = auth["xApiKey"]?.trim().orEmpty()
            if (xApiKey.isNotEmpty()) {
                out["X-API-Key"] = sanitizeHeaderValue(xApiKey)
            }

            val cookie = auth["cookie"]?.trim().orEmpty()
            if (cookie.isNotEmpty()) {
                out["Cookie"] = sanitizeHeaderValue(cookie)
            }

            val customName = auth["headerName"]?.trim().orEmpty()
            val customValue = auth["headerValue"]?.trim().orEmpty()
            if (customName.isNotEmpty() && customValue.isNotEmpty() && !BAD_HEADER_NAME_RE.containsMatchIn(customName)) {
                out[customName] = sanitizeHeaderValue(customValue)
            }

            applyCustomHeadersJson(out, auth["customHeadersJson"])
            return out
        }
    }
}
