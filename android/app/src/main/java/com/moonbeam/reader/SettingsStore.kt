package com.moonbeam.reader

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class RuntimeLlmConfig(
    val baseUrl: String,
    val model: String,
    val fastModel: String,
    val apiKey: String,
    val temperature: Double,
    val maxTokens: Int?,
    val searchProvider: String,
    val searchApiKey: String,
    val searxngUrl: String,
    val aiSearchBaseUrl: String,
    val aiSearchModel: String,
    val aiSearchApiKey: String,
    val aiSearchExtraBody: String
)

class SettingsStore(context: Context, rootDir: File) {
    private val file = File(rootDir, "settings.json")
    private val keyAlias = "moonbeam_settings_aes_v1"
    private var state: JSONObject

    init {
        state = loadFromDisk()
    }

    private fun getOrCreateAesKey(): SecretKey? {
        return try {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val existing = ks.getKey(keyAlias, null) as? SecretKey
            if (existing != null) return existing
            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            gen.init(
                KeyGenParameterSpec.Builder(
                    keyAlias,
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
                    val iv = combined.copyOfRange(0, 12)
                    val ct = combined.copyOfRange(12, combined.size)
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
                    String(cipher.doFinal(ct), Charsets.UTF_8)
                }
                stored.startsWith("b64:") -> {
                    String(Base64.decode(stored.removePrefix("b64:"), Base64.NO_WRAP), Charsets.UTF_8)
                }
                else -> stored
            }
        } catch (_: Exception) {
            ""
        }
    }

    private fun maskKey(plain: String): String {
        if (plain.isEmpty()) return ""
        if (plain.length <= 8) return "••••"
        return "${plain.take(4)}••••${plain.takeLast(4)}"
    }

    private fun builtinProviders(): JSONArray {
        val list = listOf(
            arrayOf("openai", "OpenAI", "https://api.openai.com/v1", "gpt-4o", "gpt-4o-mini"),
            arrayOf("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "deepseek-chat", "deepseek-chat"),
            arrayOf("qwen", "通义千问 (DashScope)", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus", "qwen-turbo"),
            arrayOf("gemini", "Gemini (OpenAI 兼容)", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-flash", "gemini-2.5-flash"),
            arrayOf("claude", "Claude (OpenAI 兼容)", "https://api.anthropic.com/v1", "claude-3-5-sonnet-latest", "claude-3-5-haiku-latest"),
            arrayOf("siliconflow", "硅基流动", "https://api.siliconflow.cn/v1", "Qwen/Qwen2.5-72B-Instruct", "Qwen/Qwen2.5-7B-Instruct"),
            arrayOf("volcengine", "火山方舟", "https://ark.cn-beijing.volces.com/api/v3", "doubao-1-5-pro-32k-250115", "doubao-1-5-lite-32k-250115"),
            arrayOf("ollama", "本地 Ollama", "http://127.0.0.1:11434/v1", "qwen2.5:7b", "qwen2.5:7b"),
            arrayOf("lmstudio", "LM Studio", "http://127.0.0.1:1234/v1", "local-model", "local-model")
        )
        val arr = JSONArray()
        for (item in list) {
            arr.put(
                JSONObject().apply {
                    put("id", item[0])
                    put("label", item[1])
                    put("baseUrl", item[2])
                    put("model", item[3])
                    put("fastModel", item[4])
                    put("builtin", true)
                }
            )
        }
        return arr
    }

    private fun defaultState(): JSONObject {
        return JSONObject().apply {
            put("activeProviderId", "openai")
            put("modelProviders", builtinProviders())
            put("theme", "light")
            put("searchProvider", "duckduckgo")
            put("searxngUrl", "http://localhost:8080")
            put("aiSearchBaseUrl", "")
            put("aiSearchModel", "")
            put("aiSearchExtraBody", "")
            put("fontSize", 16.5)
            put("paperWidth", 760)
            put("paperMarginX", 18)
            put("pdfFitWidth", true)
            put("readerFontFamily", "")
            put("uiFontFamily", "")
            put("accentColor", "")
            put("paperBgPreset", "default")
            put("defaultMarkStyle", "highlight")
            put("customPrompts", JSONObject())
            put("temperature", 0.35)
            put("maxTokens", JSONObject.NULL)
            put("closeBehavior", "quit")
            put("pdfLayoutMode", "scroll")
        }
    }

    private fun loadFromDisk(): JSONObject {
        val base = defaultState()
        if (!file.exists()) return base
        return try {
            val loaded = JSONObject(file.readText(Charsets.UTF_8))
            val keys = loaded.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                base.put(k, loaded.get(k))
            }
            if (!base.has("modelProviders") || base.getJSONArray("modelProviders").length() == 0) {
                base.put("modelProviders", builtinProviders())
            }
            base
        } catch (_: Exception) {
            base
        }
    }

    private fun saveToDisk() {
        file.parentFile?.mkdirs()
        file.writeText(state.toString(2), Charsets.UTF_8)
    }

    private fun findProvider(id: String?): JSONObject? {
        if (id.isNullOrBlank()) return null
        val arr = state.getJSONArray("modelProviders")
        for (i in 0 until arr.length()) {
            val p = arr.getJSONObject(i)
            if (p.optString("id") == id) return p
        }
        return null
    }

    @Synchronized
    fun getPublicSettings(): JSONObject {
        val providers = state.getJSONArray("modelProviders")
        val pubProviders = JSONArray()
        val activeId = state.optString("activeProviderId", "openai")
        var activePub: JSONObject? = null

        for (i in 0 until providers.length()) {
            val raw = providers.getJSONObject(i)
            val plainKey = decryptSecret(raw.optString("encryptedApiKey", ""))
            val pub = JSONObject().apply {
                put("id", raw.optString("id"))
                put("label", raw.optString("label"))
                put("baseUrl", raw.optString("baseUrl"))
                put("model", raw.optString("model"))
                put("fastModel", raw.optString("fastModel"))
                put("hasApiKey", plainKey.isNotEmpty())
                put("apiKeyPreview", maskKey(plainKey))
                put("builtin", raw.optBoolean("builtin", false))
            }
            pubProviders.put(pub)
            if (pub.optString("id") == activeId) activePub = pub
        }
        val active = activePub ?: pubProviders.getJSONObject(0)
        val searchKey = decryptSecret(state.optString("encryptedSearchApiKey", ""))
        val aiSearchKey = decryptSecret(state.optString("encryptedAiSearchApiKey", ""))

        return JSONObject().apply {
            put("activeProviderId", active.optString("id"))
            put("modelProviders", pubProviders)
            put("baseUrl", active.optString("baseUrl"))
            put("model", active.optString("model"))
            put("fastModel", active.optString("fastModel"))
            put("hasApiKey", active.optBoolean("hasApiKey"))
            put("apiKeyPreview", active.optString("apiKeyPreview"))
            put("customModelPresets", JSONArray())
            put("theme", state.optString("theme", "light"))
            put("searchProvider", state.optString("searchProvider", "duckduckgo"))
            put("hasSearchApiKey", searchKey.isNotEmpty())
            put("searchApiKeyPreview", maskKey(searchKey))
            put("searxngUrl", state.optString("searxngUrl", "http://localhost:8080"))
            put("aiSearchBaseUrl", state.optString("aiSearchBaseUrl", ""))
            put("aiSearchModel", state.optString("aiSearchModel", ""))
            put("hasAiSearchApiKey", aiSearchKey.isNotEmpty())
            put("aiSearchApiKeyPreview", maskKey(aiSearchKey))
            put("aiSearchExtraBody", state.optString("aiSearchExtraBody", ""))
            put("fontSize", state.optDouble("fontSize", 16.5))
            put("paperWidth", state.optInt("paperWidth", 760))
            put("paperMarginX", state.optInt("paperMarginX", 18))
            put("pdfFitWidth", state.optBoolean("pdfFitWidth", true))
            put("readerFontFamily", state.optString("readerFontFamily", ""))
            put("uiFontFamily", state.optString("uiFontFamily", ""))
            put("accentColor", state.optString("accentColor", ""))
            put("paperBgPreset", state.optString("paperBgPreset", "default"))
            put("defaultMarkStyle", state.optString("defaultMarkStyle", "highlight"))
            put("customPrompts", state.optJSONObject("customPrompts") ?: JSONObject())
            put("temperature", state.optDouble("temperature", 0.35))
            put("maxTokens", if (state.isNull("maxTokens")) JSONObject.NULL else state.optInt("maxTokens"))
            put("closeBehavior", "quit")
            put("pdfLayoutMode", state.optString("pdfLayoutMode", "scroll"))
        }
    }

    @Synchronized
    fun saveSettings(patch: JSONObject): JSONObject {
        if (patch.has("activeProviderId")) {
            state.put("activeProviderId", patch.optString("activeProviderId", "openai"))
        }
        val incomingProviders = patch.optJSONArray("modelProviders")
        if (incomingProviders != null && incomingProviders.length() > 0) {
            val nextArr = JSONArray()
            for (i in 0 until incomingProviders.length()) {
                val inc = incomingProviders.getJSONObject(i)
                val id = inc.optString("id")
                val existing = findProvider(id)
                val rawApiKey = if (inc.isNull("apiKey")) "" else inc.optString("apiKey", "").trim()
                val encrypted = when {
                    inc.optBoolean("clearApiKey", false) -> ""
                    rawApiKey.isNotEmpty() -> encryptSecret(rawApiKey)
                    else -> existing?.optString("encryptedApiKey", "") ?: ""
                }
                nextArr.put(
                    JSONObject().apply {
                        put("id", id)
                        put("label", inc.optString("label", id))
                        put("baseUrl", inc.optString("baseUrl", ""))
                        put("model", inc.optString("model", ""))
                        put("fastModel", inc.optString("fastModel", ""))
                        put("builtin", inc.optBoolean("builtin", false))
                        if (encrypted.isNotEmpty()) put("encryptedApiKey", encrypted)
                    }
                )
            }
            state.put("modelProviders", nextArr)
        }

        val rawSearchKey = if (patch.isNull("searchApiKey")) "" else patch.optString("searchApiKey", "").trim()
        if (patch.optBoolean("clearSearchApiKey", false)) {
            state.remove("encryptedSearchApiKey")
        } else if (rawSearchKey.isNotEmpty()) {
            state.put("encryptedSearchApiKey", encryptSecret(rawSearchKey))
        }

        val rawAiSearchKey = if (patch.isNull("aiSearchApiKey")) "" else patch.optString("aiSearchApiKey", "").trim()
        if (patch.optBoolean("clearAiSearchApiKey", false)) {
            state.remove("encryptedAiSearchApiKey")
        } else if (rawAiSearchKey.isNotEmpty()) {
            state.put("encryptedAiSearchApiKey", encryptSecret(rawAiSearchKey))
        }

        val simpleKeys = listOf(
            "theme", "searchProvider", "searxngUrl", "aiSearchBaseUrl", "aiSearchModel",
            "aiSearchExtraBody", "fontSize", "paperWidth", "paperMarginX", "pdfFitWidth",
            "readerFontFamily", "uiFontFamily", "accentColor", "paperBgPreset",
            "defaultMarkStyle", "temperature", "maxTokens", "pdfLayoutMode"
        )
        for (k in simpleKeys) {
            if (patch.has(k)) state.put(k, patch.get(k))
        }
        val incomingPrompts = patch.optJSONObject("customPrompts")
        if (incomingPrompts != null) {
            val cur = state.optJSONObject("customPrompts") ?: JSONObject()
            val pk = incomingPrompts.keys()
            while (pk.hasNext()) {
                val key = pk.next()
                cur.put(key, incomingPrompts.optString(key, ""))
            }
            state.put("customPrompts", cur)
        }

        saveToDisk()
        return getPublicSettings()
    }

    @Synchronized
    fun getRuntimeConfig(explicitProviderId: String? = null): RuntimeLlmConfig {
        val searchKey = decryptSecret(state.optString("encryptedSearchApiKey", ""))
        val aiSearchKey = decryptSecret(state.optString("encryptedAiSearchApiKey", ""))
        val maxTokens = if (state.isNull("maxTokens")) null else state.optInt("maxTokens")
        val provider = if (!explicitProviderId.isNullOrBlank()) {
            findProvider(explicitProviderId)
        } else {
            findProvider(state.optString("activeProviderId", "openai"))
                ?: state.getJSONArray("modelProviders").optJSONObject(0)
        }
        // Strictly match PR #44: unknown explicit providerId returns empty credentials
        if (provider == null) {
            return RuntimeLlmConfig(
                baseUrl = "",
                model = "",
                fastModel = "",
                apiKey = "",
                temperature = state.optDouble("temperature", 0.35),
                maxTokens = maxTokens,
                searchProvider = state.optString("searchProvider", "duckduckgo"),
                searchApiKey = searchKey,
                searxngUrl = state.optString("searxngUrl", "http://localhost:8080"),
                aiSearchBaseUrl = state.optString("aiSearchBaseUrl", ""),
                aiSearchModel = state.optString("aiSearchModel", ""),
                aiSearchApiKey = aiSearchKey,
                aiSearchExtraBody = state.optString("aiSearchExtraBody", "")
            )
        }
        return RuntimeLlmConfig(
            baseUrl = provider.optString("baseUrl", ""),
            model = provider.optString("model", ""),
            fastModel = provider.optString("fastModel", ""),
            apiKey = decryptSecret(provider.optString("encryptedApiKey", "")),
            temperature = state.optDouble("temperature", 0.35),
            maxTokens = maxTokens,
            searchProvider = state.optString("searchProvider", "duckduckgo"),
            searchApiKey = searchKey,
            searxngUrl = state.optString("searxngUrl", "http://localhost:8080"),
            aiSearchBaseUrl = state.optString("aiSearchBaseUrl", ""),
            aiSearchModel = state.optString("aiSearchModel", ""),
            aiSearchApiKey = aiSearchKey,
            aiSearchExtraBody = state.optString("aiSearchExtraBody", "")
        )
    }
}
