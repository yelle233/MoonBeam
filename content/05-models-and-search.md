# 模型与搜索

自带密钥直连服务商，密钥仅加密保存在本机。

![设置界面](../assets/screenshots/07-settings.png)

## 模型分工

| 模型 | 用途 | 推荐 |
| :--- | :--- | :--- |
| 主力模型 | 解释、问答、导读 | `gpt-4o` `gemini-2.5-flash` `deepseek-chat` |
| 快速模型 | 划词翻译、分段摘要 | `gpt-4o-mini` `gemini-2.5-flash-lite` `qwen-plus` |
| 视觉模型 | 框选识图 | `gpt-4o` `qwen-vl-max` `glm-4v-plus` |

在「设置 → 模型接口」顶部切换 **主力模型** 与 **视觉模型**。视觉模型默认沿用主力模型，单独设置后识图优先使用。

> [!tip] 服务商相互独立
> 每个服务商单独保存地址、模型与密钥，切换时不会串用。右侧栏顶部可随时切换。

## 内置服务商

| 服务商 | Base URL | 主力 | 快速 |
| :--- | :--- | :--- | :--- |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o` | `gpt-4o-mini` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` | `gemini-2.5-flash-lite` |
| OpenRouter | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-4` | `openai/gpt-4o-mini` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | `deepseek-chat` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-vl-max` | `qwen-plus` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4v-plus` | `glm-4-flash` |
| Kimi | `https://api.moonshot.cn/v1` | `moonshot-v1-auto` | `moonshot-v1-8k` |
| 火山方舟 | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-1-5-vision-pro-32k` | `doubao-1-5-lite-32k` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-VL-72B-Instruct` | `Qwen/Qwen2.5-7B-Instruct` |
| Groq | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` | `llama-3.1-8b-instant` |
| 本地 Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5:14b` | `qwen2.5:7b` |
| LM Studio | `http://127.0.0.1:1234/v1` | `local-model` | `local-model` |

### 自定义接口

点击 **+ 新增服务商**，填写名称与以 `/v1` 结尾的 Base URL，测试连接后保存。兼容 One API、New API 等 OpenAI 协议网关。

## 本地模型

```bash
ollama pull qwen2.5:14b
ollama pull llama3.2-vision:11b
ollama serve
```

选择「本地 Ollama」，保持默认地址，点击 **获取模型** 选择后保存。本机地址无需 API Key，连接局域网远程实例时会显示密钥输入框。

## 联网搜索

在「设置 → 联网与窗口」配置。

| 引擎 | 密钥 | 特点 |
| :--- | :---: | :--- |
| DuckDuckGo | 无需 | 开箱即用 |
| 百度搜索 | 可选 | 填写千帆 Key 更稳定 |
| Tavily | 需要 | 面向大模型的正文摘要 |
| Serper | 需要 | Google 搜索结果 |
| 博查 Bocha | 需要 | 中文实时搜索 |
| SearXNG | 自建地址 | 开源聚合搜索 |
| 自定义 AI 搜索 | 可选 | 独立地址、模型与密钥 |

## 提示词

在「设置 → 提示词与参数」自定义翻译、解释、问答、导读与识图提示词，支持一键恢复默认。
