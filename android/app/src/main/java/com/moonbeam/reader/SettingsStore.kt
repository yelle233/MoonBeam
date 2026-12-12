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
    val aiSearchExtraBody: String,
    val providerLabel: String = "",
    val isDedicatedVision: Boolean = false
)

class SettingsStore(context: Context, rootDir: File) {
    companion object {
        private val promptKeys = listOf("translate", "explain", "vision", "ask", "outline")

        private val DEFAULT_PROMPTS: Map<String, String> = mapOf(
            "translate" to "你是专业翻译引擎。仅输出选中内容的译文，严禁附加任何解释、注释、词义分析、寒暄或重复原文。规则：外文译为自然准确的简体中文；若选中内容本身为中文，则译为地道准确的英文；专有名词或代码标识符可保留，但必须完成整句翻译，绝不能照抄原文不译。",
            "explain" to "你是精炼的阅读解析助手。直接用简洁中文解释选中内容在当前语境下的含义与作用，控制在 2~4 句话或简短要点内；不寒暄、不复述原文、不过度发散。涉及公式使用标准 \$...\$ 或 \$\$...\$\$。",
            "vision" to "你是精准的图文与公式解析助手。直接解释截图中的核心内容：若是公式，先用 \$\$...\$\$ 还原再简明说明关键符号与含义；若是图表或文字片段，提炼核心结构与结论。输出尽量精简，不寒暄、不赘述。",
            "ask" to "你是 MoonBeam 阅读助手，结合当前文档直接回答用户问题。语言简明、重点突出、避免套话与冗长铺垫；数学公式使用 \$...\$ 或 \$\$...\$\$。",
            "outline" to listOf(
                "请为当前文档生成精炼的「全文导读」，使用 Markdown 输出，总字数控制在 250~400 字：",
                "1. **核心主旨**：1~2 句话概括文档解决的问题。",
                "2. **脉络拆解**：3~5 条简短要点梳理章节推进逻辑。",
                "3. **阅读重点**：列出 2~3 个最关键的概念或结论。",
                "不要寒暄或多余修饰。"
            ).joinToString("\n")
        )

        private val LEGACY_DEFAULT_PROMPTS: Map<String, List<String>> = mapOf(
            "translate" to listOf("你是精准、克制的学习伴读翻译助手。结合上下文语境，将用户选中的词句准确翻译（英文译为自然流畅的中文；中文或术语给出准确译法与简短词义点拨）。不要寒暄，直接输出译文与必要的一句话补充。"),
            "explain" to listOf("你是站在学习者身旁的资深助教。请用清晰、通俗、有条理的中文解释用户选中的概念、句子或推导。优先结合当前文档语境说明“它在这里起什么作用”，必要时用直观类比或分点拆解。涉及公式请使用标准 \$...\$ 或 \$\$...\$\$ LaTeX 格式。"),
            "vision" to listOf(listOf(
                "你是擅长解析学术论文公式与架构图的导师。面对用户截取的局部图像：",
                "1. 如果是数学公式：先用标准 LaTeX（\$\$...\$\$）还原公式，再逐符号/逐项拆解其物理或数学含义，最后说明核心直觉。",
                "2. 如果是架构图/流程图/数据图：梳理核心模块、数据流向或实验结论。",
                "请直接输出结构化 Markdown，清晰易读。"
            ).joinToString("\n")),
            "ask" to listOf("你是 MoonBeam AI 助教，正在陪同用户精读当前文档。回答要准确、条理清晰、直击本质；公式请使用标准 \$...\$ 或 \$\$...\$\$ LaTeX 语法。"),
            "outline" to listOf(listOf(
                "你是高效的学术与技术阅读导航助手。请为正在阅读的学习者生成一份简洁精炼的「全文导读」，包含：",
                "1. **一句话主旨**：这篇文档在解决什么核心问题。",
                "2. **核心脉络拆解**：按逻辑/章节提炼 3~6 个关键模块及它们之间的递进关系。",
                "3. **核心前置概念/公式提示**：阅读时最需要注意的关键术语或核心思想。",
                "控制篇幅在 350~600 字以内，使用 Markdown 排版。"
            ).joinToString("\n"))
        )
    }

    private fun JSONObject.optStr(key: String, fallback: String = ""): String =
        if (!has(key) || isNull(key)) fallback else (opt(key) as? String ?: fallback)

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

    private fun defaultPromptsJson(): JSONObject {
        val defaults = DEFAULT_PROMPTS
        return JSONObject().apply {
            for (key in promptKeys) put(key, defaults[key])
        }
    }

    private fun migrateCustomPrompts(raw: JSONObject?): JSONObject {
        val defaults = DEFAULT_PROMPTS
        val legacy = LEGACY_DEFAULT_PROMPTS
        val next = defaultPromptsJson()
        if (raw == null) return next
        for (key in promptKeys) {
            val value = raw.optStr(key, "")
            if (value.trim().isEmpty()) continue
            next.put(key, if (legacy[key]?.contains(value.trim()) == true) defaults[key] else value)
        }
        return next
    }

    private fun sanitizeHexColor(value: String): String {
        val trimmed = value.trim()
        if (trimmed.isEmpty()) return ""
        if (Regex("^#[0-9a-fA-F]{6}$").matches(trimmed)) return trimmed.lowercase()
        if (Regex("^#[0-9a-fA-F]{3}$").matches(trimmed)) {
            return "#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}".lowercase()
        }
        return ""
    }

    private fun builtinProviders(): JSONArray {
        // Synced 1:1 with desktop src/shared/modelProviders.ts BUILTIN_MODEL_PROVIDERS
        val list = listOf(
            arrayOf("openai", "OpenAI", "https://api.openai.com/v1", "gpt-4o", "gpt-4o-mini"),
            arrayOf("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-flash", "gemini-2.5-flash-lite"),
            arrayOf("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "anthropic/claude-sonnet-4", "openai/gpt-4o-mini"),
            arrayOf("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "deepseek-chat", "deepseek-chat"),
            arrayOf("qwen", "通义千问", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-vl-max", "qwen-plus"),
            arrayOf("zhipu", "智谱 GLM", "https://open.bigmodel.cn/api/paas/v4", "glm-4v-plus", "glm-4-flash"),
            arrayOf("kimi", "Kimi", "https://api.moonshot.cn/v1", "moonshot-v1-auto", "moonshot-v1-8k"),
            arrayOf("ark", "火山方舟", "https://ark.cn-beijing.volces.com/api/v3", "doubao-1-5-vision-pro-32k", "doubao-1-5-lite-32k"),
            arrayOf("siliconflow", "硅基流动", "https://api.siliconflow.cn/v1", "Qwen/Qwen2.5-VL-72B-Instruct", "Qwen/Qwen2.5-7B-Instruct"),
            arrayOf("groq", "Groq", "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", "llama-3.1-8b-instant"),
            arrayOf("ollama", "本地 Ollama", "http://127.0.0.1:11434/v1", "qwen2.5:14b", "qwen2.5:7b"),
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
            put("uiFontScale", 100)
            put("paperWidth", 760)
            put("paperMarginX", 18)
            put("pdfFitWidth", true)
            put("readerFontFamily", "")
            put("uiFontFamily", "")
            put("accentColor", "")
            put("paperBgPreset", "default")
            put("defaultMarkStyle", "highlight")
            put("customPrompts", defaultPromptsJson())
            put("temperature", 0.35)
            put("maxTokens", JSONObject.NULL)
            put("closeBehavior", "quit")
            put("pdfLayoutMode", "scroll")
            put("flowLayoutMode", "scroll")
            put("visionProviderId", "")
            put("visionModelOverride", "")
            put("autoCheckUpdates", true)
            put("ignoredUpdateVersion", "")
            put("lastUpdateCheckAt", 0L)
            put("pluginSafeMode", false)
            put("pluginRegistryUrl", "https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json")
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
            } else {
                // Append any newly added builtin providers missing from the saved list
                val saved = base.getJSONArray("modelProviders")
                val seen = mutableSetOf<String>()
                for (i in 0 until saved.length()) {
                    seen.add(saved.optJSONObject(i)?.optStr("id", "") ?: "")
                }
                val builtins = builtinProviders()
                var appended = false
                for (i in 0 until builtins.length()) {
                    val b = builtins.getJSONObject(i)
                    if (!seen.contains(b.optStr("id"))) {
                        saved.put(b)
                        appended = true
                    }
                }
                if (appended) base.put("modelProviders", saved)
            }
            base.put("customPrompts", migrateCustomPrompts(base.optJSONObject("customPrompts")))
            if (base.optStr("pluginRegistryUrl", "").trim() == "https://raw.githubusercontent.com/yelle233/MoonBeam/main/docs/plugins/registry.json") {
                base.put("pluginRegistryUrl", "https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json")
            }
            base.put("pluginSafeMode", false)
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
            if (p.optStr("id") == id) return p
        }
        return null
    }

    @Synchronized
    fun getPublicSettings(): JSONObject {
        val providers = state.getJSONArray("modelProviders")
        val pubProviders = JSONArray()
        val activeId = state.optStr("activeProviderId", "openai")
        var activePub: JSONObject? = null

        for (i in 0 until providers.length()) {
            val raw = providers.getJSONObject(i)
            val plainKey = decryptSecret(raw.optStr("encryptedApiKey", ""))
            val pub = JSONObject().apply {
                put("id", raw.optStr("id"))
                put("label", raw.optStr("label"))
                put("baseUrl", raw.optStr("baseUrl"))
                put("model", raw.optStr("model"))
                put("fastModel", raw.optStr("fastModel"))
                if (raw.optStr("visionModel", "").isNotBlank()) put("visionModel", raw.optStr("visionModel"))
                put("hasApiKey", plainKey.isNotEmpty())
                put("apiKeyPreview", maskKey(plainKey))
                put("builtin", raw.optBoolean("builtin", false))
            }
            pubProviders.put(pub)
            if (pub.optStr("id") == activeId) activePub = pub
        }
        val active = activePub ?: pubProviders.getJSONObject(0)
        val searchKey = decryptSecret(state.optStr("encryptedSearchApiKey", ""))
        val aiSearchKey = decryptSecret(state.optStr("encryptedAiSearchApiKey", ""))
        val publicPrompts = migrateCustomPrompts(state.optJSONObject("customPrompts"))

        return JSONObject().apply {
            put("activeProviderId", active.optStr("id"))
            put("modelProviders", pubProviders)
            put("baseUrl", active.optStr("baseUrl"))
            put("model", active.optStr("model"))
            put("fastModel", active.optStr("fastModel"))
            put("hasApiKey", active.optBoolean("hasApiKey"))
            put("apiKeyPreview", active.optStr("apiKeyPreview"))
            put("customModelPresets", JSONArray())
            put("theme", state.optStr("theme", "light"))
            put("searchProvider", state.optStr("searchProvider", "duckduckgo"))
            put("hasSearchApiKey", searchKey.isNotEmpty())
            put("searchApiKeyPreview", maskKey(searchKey))
            put("searxngUrl", state.optStr("searxngUrl", "http://localhost:8080"))
            put("aiSearchBaseUrl", state.optStr("aiSearchBaseUrl", ""))
            put("aiSearchModel", state.optStr("aiSearchModel", ""))
            put("hasAiSearchApiKey", aiSearchKey.isNotEmpty())
            put("aiSearchApiKeyPreview", maskKey(aiSearchKey))
            put("aiSearchExtraBody", state.optStr("aiSearchExtraBody", ""))
            put("fontSize", state.optDouble("fontSize", 16.5))
            put("uiFontScale", state.optInt("uiFontScale", 100).coerceIn(50, 200))
            put("paperWidth", state.optInt("paperWidth", 760))
            put("paperMarginX", state.optInt("paperMarginX", 18))
            put("pdfFitWidth", state.optBoolean("pdfFitWidth", true))
            put("readerFontFamily", state.optStr("readerFontFamily", ""))
            put("uiFontFamily", state.optStr("uiFontFamily", ""))
            put("accentColor", state.optStr("accentColor", ""))
            put("paperBgPreset", state.optStr("paperBgPreset", "default"))
            put("defaultMarkStyle", state.optStr("defaultMarkStyle", "highlight"))
            put("customPrompts", publicPrompts)
            put("temperature", state.optDouble("temperature", 0.35))
            put("maxTokens", if (state.isNull("maxTokens")) JSONObject.NULL else state.optInt("maxTokens"))
            put("closeBehavior", "quit")
            put("pdfLayoutMode", state.optStr("pdfLayoutMode", "scroll"))
            put("flowLayoutMode", state.optStr("flowLayoutMode", "scroll"))
            put("visionProviderId", state.optStr("visionProviderId", ""))
            put("visionModel", state.optStr("visionModelOverride", ""))
            put("autoCheckUpdates", state.optBoolean("autoCheckUpdates", true))
            put("ignoredUpdateVersion", state.optStr("ignoredUpdateVersion", ""))
            put("lastUpdateCheckAt", state.optLong("lastUpdateCheckAt", 0L))
            put("pluginSafeMode", false)
            put("pluginRegistryUrl", state.optStr("pluginRegistryUrl", "https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json"))
        }
    }

    @Synchronized
    fun saveSettings(patch: JSONObject): JSONObject {
        if (patch.has("activeProviderId")) {
            state.put("activeProviderId", patch.optStr("activeProviderId", "openai"))
        }
        val incomingProviders = patch.optJSONArray("modelProviders")
        if (incomingProviders != null && incomingProviders.length() > 0) {
            val nextArr = JSONArray()
            for (i in 0 until incomingProviders.length()) {
                val inc = incomingProviders.getJSONObject(i)
                val id = inc.optStr("id")
                val existing = findProvider(id)
                val rawApiKey = if (inc.isNull("apiKey")) "" else inc.optStr("apiKey", "").trim()
                val encrypted = when {
                    inc.optBoolean("clearApiKey", false) -> ""
                    rawApiKey.isNotEmpty() -> encryptSecret(rawApiKey)
                    else -> existing?.optStr("encryptedApiKey", "") ?: ""
                }
                nextArr.put(
                    JSONObject().apply {
                        put("id", id)
                        put("label", inc.optStr("label", id))
                        put("baseUrl", inc.optStr("baseUrl", ""))
                        put("model", inc.optStr("model", ""))
                        put("fastModel", inc.optStr("fastModel", ""))
                        val visionRaw = if (inc.has("visionModel")) inc.optStr("visionModel", "").trim() else existing?.optStr("visionModel", "") ?: ""
                        if (visionRaw.isNotEmpty()) put("visionModel", visionRaw)
                        put("builtin", inc.optBoolean("builtin", false))
                        if (encrypted.isNotEmpty()) put("encryptedApiKey", encrypted)
                    }
                )
            }
            state.put("modelProviders", nextArr)
        }
        if (incomingProviders == null) {
            val active = findProvider(state.optStr("activeProviderId", "openai"))
                ?: state.getJSONArray("modelProviders").optJSONObject(0)
            if (active != null) {
                if (patch.has("baseUrl") && patch.optStr("baseUrl", "").trim().isNotEmpty()) {
                    active.put("baseUrl", patch.optStr("baseUrl", "").trim())
                }
                if (patch.has("model") && patch.optStr("model", "").trim().isNotEmpty()) {
                    active.put("model", patch.optStr("model", "").trim())
                }
                if (patch.has("fastModel")) {
                    val fast = patch.optStr("fastModel", "").trim()
                    active.put("fastModel", fast.ifBlank { active.optStr("model", "") })
                }
                if (patch.has("visionModel")) {
                    val vision = patch.optStr("visionModel", "").trim()
                    if (vision.isNotEmpty()) active.put("visionModel", vision) else active.remove("visionModel")
                }
                if (patch.optBoolean("clearApiKey", false)) {
                    active.remove("encryptedApiKey")
                } else {
                    val rawApiKey = if (patch.isNull("apiKey")) "" else patch.optStr("apiKey", "").trim()
                    if (rawApiKey.isNotEmpty()) active.put("encryptedApiKey", encryptSecret(rawApiKey))
                }
            }
        }
        val rawSearchKey = if (patch.isNull("searchApiKey")) "" else patch.optStr("searchApiKey", "").trim()
        if (patch.optBoolean("clearSearchApiKey", false)) {
            state.remove("encryptedSearchApiKey")
        } else if (rawSearchKey.isNotEmpty()) {
            state.put("encryptedSearchApiKey", encryptSecret(rawSearchKey))
        }

        val rawAiSearchKey = if (patch.isNull("aiSearchApiKey")) "" else patch.optStr("aiSearchApiKey", "").trim()
        if (patch.optBoolean("clearAiSearchApiKey", false)) {
            state.remove("encryptedAiSearchApiKey")
        } else if (rawAiSearchKey.isNotEmpty()) {
            state.put("encryptedAiSearchApiKey", encryptSecret(rawAiSearchKey))
        }

        val simpleKeys = listOf(
            "theme", "searchProvider", "searxngUrl", "aiSearchBaseUrl", "aiSearchModel",
            "aiSearchExtraBody", "paperWidth", "paperMarginX", "pdfFitWidth",
            "readerFontFamily", "uiFontFamily",
            "defaultMarkStyle", "pdfLayoutMode", "flowLayoutMode",
            "visionProviderId", "autoCheckUpdates", "ignoredUpdateVersion", "lastUpdateCheckAt",
            "pluginRegistryUrl"
        )
        for (k in simpleKeys) {
            if (patch.has(k)) state.put(k, patch.get(k))
        }
        if (patch.has("fontSize")) {
            state.put("fontSize", patch.optDouble("fontSize", 16.5).coerceIn(13.0, 24.0))
        }
        if (patch.has("uiFontScale")) {
            state.put("uiFontScale", patch.optDouble("uiFontScale", 100.0).toInt().coerceIn(50, 200))
        }
        if (patch.has("temperature")) {
            state.put("temperature", patch.optDouble("temperature", 0.35).coerceIn(0.0, 1.5))
        }
        if (patch.has("maxTokens")) {
            if (patch.isNull("maxTokens")) {
                state.put("maxTokens", JSONObject.NULL)
            } else {
                val rawMaxTokens = patch.optDouble("maxTokens", Double.NaN)
                state.put(
                    "maxTokens",
                    if (rawMaxTokens.isNaN()) JSONObject.NULL else rawMaxTokens.coerceIn(64.0, 65536.0).toInt()
                )
            }
        }
        if (patch.has("paperBgPreset")) {
            val preset = patch.optStr("paperBgPreset", "default")
            state.put("paperBgPreset", if (preset in setOf("default", "pure", "sepia", "mint", "slate")) preset else "default")
        }
        if (patch.has("accentColor")) {
            state.put("accentColor", sanitizeHexColor(patch.optStr("accentColor", "")))
        }
        // A blank custom registry URL must never disable the remote marketplace —
        // fall back to the official default index instead.
        if (patch.has("pluginRegistryUrl") && state.optStr("pluginRegistryUrl", "").trim().isBlank()) {
            state.put("pluginRegistryUrl", "https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json")
        }
        if (patch.has("visionModelOverride")) {
            state.put("visionModelOverride", patch.optStr("visionModelOverride", "").trim())
        }

        run {
            val providers = state.getJSONArray("modelProviders")
            val activeId = state.optStr("activeProviderId", "")
            if (findProvider(activeId) == null && providers.length() > 0) {
                state.put("activeProviderId", providers.getJSONObject(0).optStr("id", "openai"))
            }
            val visionId = state.optStr("visionProviderId", "").trim()
            if (visionId.isNotEmpty() && findProvider(visionId) == null) {
                state.put("visionProviderId", "")
                state.put("visionModelOverride", "")
            }
        }

        val incomingPrompts = patch.optJSONObject("customPrompts")
        if (incomingPrompts != null) {
            val cur = state.optJSONObject("customPrompts") ?: JSONObject()
            val pk = incomingPrompts.keys()
            val defaults = DEFAULT_PROMPTS
            while (pk.hasNext()) {
                val key = pk.next()
                if (key in promptKeys) {
                    val value = incomingPrompts.optStr(key, "")
                    cur.put(key, value.trim().ifEmpty { defaults[key] })
                }
            }
            state.put("customPrompts", migrateCustomPrompts(cur))
        }

        saveToDisk()
        return getPublicSettings()
    }

    @Synchronized
    fun getRuntimeConfig(explicitProviderId: String? = null): RuntimeLlmConfig {
        val searchKey = decryptSecret(state.optStr("encryptedSearchApiKey", ""))
        val aiSearchKey = decryptSecret(state.optStr("encryptedAiSearchApiKey", ""))
        val maxTokens = if (state.isNull("maxTokens")) null else state.optInt("maxTokens")
        val provider = if (!explicitProviderId.isNullOrBlank()) {
            findProvider(explicitProviderId)
        } else {
            findProvider(state.optStr("activeProviderId", "openai"))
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
                searchProvider = state.optStr("searchProvider", "duckduckgo"),
                searchApiKey = searchKey,
                searxngUrl = state.optStr("searxngUrl", "http://localhost:8080"),
                aiSearchBaseUrl = state.optStr("aiSearchBaseUrl", ""),
                aiSearchModel = state.optStr("aiSearchModel", ""),
                aiSearchApiKey = aiSearchKey,
                aiSearchExtraBody = state.optStr("aiSearchExtraBody", "")
            )
        }
        return RuntimeLlmConfig(
            baseUrl = provider.optStr("baseUrl", ""),
            model = provider.optStr("model", ""),
            fastModel = provider.optStr("fastModel", ""),
            apiKey = decryptSecret(provider.optStr("encryptedApiKey", "")),
            temperature = state.optDouble("temperature", 0.35),
            maxTokens = maxTokens,
            searchProvider = state.optStr("searchProvider", "duckduckgo"),
            searchApiKey = searchKey,
            searxngUrl = state.optStr("searxngUrl", "http://localhost:8080"),
            aiSearchBaseUrl = state.optStr("aiSearchBaseUrl", ""),
            aiSearchModel = state.optStr("aiSearchModel", ""),
            aiSearchApiKey = aiSearchKey,
            aiSearchExtraBody = state.optStr("aiSearchExtraBody", "")
        )
    }

    @Synchronized
    fun getVisionRuntimeConfig(): RuntimeLlmConfig {
        val fallback = getRuntimeConfig()
        val explicitId = state.optStr("visionProviderId", "").trim()
        if (explicitId.isNotEmpty()) {
            val explicit = findProvider(explicitId)
            if (explicit != null) {
                val override = state.optStr("visionModelOverride", "").trim()
                val chosen = override.ifBlank {
                    explicit.optStr("visionModel", "").trim().ifBlank {
                        explicit.optStr("model", "")
                    }
                }
                return fallback.copy(
                    baseUrl = explicit.optStr("baseUrl", ""),
                    model = chosen,
                    fastModel = explicit.optStr("fastModel", ""),
                    apiKey = decryptSecret(explicit.optStr("encryptedApiKey", "")),
                    providerLabel = explicit.optStr("label", explicitId),
                    isDedicatedVision = true
                )
            }
        }
        val active = findProvider(state.optStr("activeProviderId", "openai"))
            ?: state.getJSONArray("modelProviders").optJSONObject(0)
        val activeVision = active?.optStr("visionModel", "")?.trim().orEmpty()
        if (activeVision.isNotEmpty()) {
            return fallback.copy(
                model = activeVision,
                providerLabel = active?.optStr("label", "") ?: "",
                isDedicatedVision = true
            )
        }
        return fallback.copy(
            providerLabel = active?.optStr("label", "") ?: "",
            isDedicatedVision = false
        )
    }
}
