# 插件开发（SDK v2）

MoonBeam（月光）自 `v1.0.8` 起内置 **Plugin SDK v2**，一套代码同时运行于 Windows、macOS、Linux 桌面端与 Android 客户端，并 **100% 向下兼容 SDK v1 插件**。插件打包为 `.zip` 即可离线安装，或托管到 GitHub 提交至 [MoonBeam-Plugins](https://github.com/yelle233/MoonBeam-Plugins) 社区市场分发。

![插件市场界面](../assets/screenshots/08-plugins.png)

:::cards
- **最小权限隔离** | 未在 `manifest.json` 声明的权限调用会立即拒绝，不拖垮宿主
- **密钥零暴露** | 插件无法读取用户 API Key，文本与视觉 AI 一律由宿主安全代理
- **免跨域网络代理** | `ctx.http.fetch` 支持本机回环 120s 长超时与 4 MiB 二进制读取
- **自动卸载清理** | 停用、卸载或重载插件时自动取消 AI 流、移除事件监听并清理注入样式
:::

> [!tip] 相关章节
> 本文聚焦开发实战；全量参数签名、返回值与事件负载请查阅 [SDK v2 接口参考](./plugin-sdk)，完整源码示例见官方仓库 [reading-companion-plugin](https://github.com/yelle233/MoonBeam/tree/main/examples/reading-companion-plugin)。

---

## 一、目录结构与 Manifest

新建插件目录（例如 `my-reading-plugin/`），至少包含 `manifest.json` 与 `main.js`：

```text
my-reading-plugin/
├── manifest.json   # 必填：插件元数据、平台与权限声明
├── main.js         # 必填：CommonJS 入口，导出 onload(ctx) / onunload()
├── styles.css      # 可选：自定义样式（需声明 ui:styles 权限）
└── cover.webp      # 可选：16:9 封面图（≤ 512 KiB，PNG / JPEG / WebP）
```

一份标准 SDK v2 `manifest.json` 示例：

```json
{
  "id": "my-vocab-helper",
  "name": "智能精读助手",
  "version": "2.0.0",
  "description": "划词速查、框选公式识图并自动回写锚定笔记。",
  "author": "your-github-id",
  "minAppVersion": "1.0.8",
  "categories": ["functionality", "productivity"],
  "platforms": ["windows", "macos", "linux", "android"],
  "cover": "cover.webp",
  "main": "main.js",
  "styles": "styles.css",
  "permissions": [
    "ui:popover",
    "ui:panel",
    "ui:styles",
    "ai:chat",
    "ai:vision",
    "library:read",
    "notes:write",
    "reader:control"
  ]
}
```

### 分类、平台与封面规范

| 配置项 | 可选值与约束 |
| :--- | :--- |
| `categories` | 多选：`functionality`（功能拓展）、`appearance`（外观样式）、`entertainment`（休闲娱乐）、`productivity`（效率提升） |
| `platforms` | 多选：`windows`、`macos`、`linux`、`android`；请只填写实际验证通过的平台 |
| `cover` | 包内相对路径（PNG / JPEG / WebP，最大 `512 KiB`，推荐 16:9 居中构图）；社区索引另可用公开 HTTPS `coverUrl` |

### 14 项权限速览

| 权限分组 | 权限标识 | 解锁能力 |
| :--- | :--- | :--- |
| 界面与语法 | `ui:popover` `ui:panel` `ui:styles` `ui:commands` | 划词/框选按钮、侧栏与设置面板、样式注入、命令动作 |
| 文档与导出 | `markdown:transform` `notes:export` | Markdown 预处理、自定义代码块、HTML 后处理、笔记导出器 |
| 网络与 AI | `network:fetch` `ai:chat` `ai:vision` | 宿主转发 HTTP/HTTPS、文本补全与流式生成、附带截图走视觉模型 |
| 书库与阅读器 | `library:read` `notes:write` `reader:control` | 读取文档与检索片段、增删改阅读笔记、控制翻页跳转与事件订阅 |
| 文档站与漫画源 | `sites:profile` `comics:source` | 扩展文档站框架解析画像、挂载第三方在线漫画图源适配器 |

> [!note] 权限校验边界
> 宿主会在加载和实际调用两个阶段检查 `permissions` 数组。上线前建议只保留真正用到的权限，降低用户安装时的顾虑。

---

## 二、入口生命周期

`main.js` 使用 CommonJS 导出 `{ onload(ctx), onunload() }`（也兼容直接导出 `function activate(ctx)`）：

```js
module.exports = {
  async onload(ctx) {
    ctx.ui.showToast(`插件已加载（SDK ${ctx.sdkVersion} · ${ctx.platform}）`)
  },
  onunload() {
    // 自定义定时器、DOM 等资源清理；事件与流式 AI 由宿主自动回收
  }
}
```

- **`ctx.sdkVersion`**：当前固定为 `'2.0'`。
- **`ctx.platform`**：运行平台标识 `'windows'` / `'macos'` / `'linux'` / `'android'`。

---

## 三、SDK v2 五大实战示例

### 示例 1：划词速查 + 独立设置面板（`ui:popover` + `ui:panel` + `ctx.storage`）

给划词气泡注册「速查」按钮，同时在「设置 → 插件」卡片右侧提供独立配置弹窗：

```js
module.exports = {
  async onload(ctx) {
    let config = (await ctx.storage.get()) || { useFastModel: true, targetLang: '简体中文' }

    ctx.registerPanel({
      id: 'settings',
      title: '速查参数',
      placement: 'settings',
      render(container, host) {
        const select = document.createElement('select')
        select.className = 'form-input'
        for (const lang of ['简体中文', 'English', '日本語']) {
          const opt = document.createElement('option')
          opt.value = lang
          opt.textContent = lang
          select.appendChild(opt)
        }
        select.value = config.targetLang || '简体中文'

        const chk = document.createElement('input')
        chk.type = 'checkbox'
        chk.checked = config.useFastModel !== false

        const label = document.createElement('label')
        label.append(chk, ' 优先使用快速模型')

        const saveBtn = document.createElement('button')
        saveBtn.type = 'button'
        saveBtn.className = 'btn-primary btn-sm'
        saveBtn.textContent = '保存设置'

        const onSave = async () => {
          const next = { targetLang: select.value, useFastModel: chk.checked }
          await ctx.storage.set(next)
          config = next
          host.showToast('插件配置已保存')
        }
        saveBtn.addEventListener('click', onSave)
        container.append(select, label, saveBtn)
        return () => saveBtn.removeEventListener('click', onSave)
      }
    })

    ctx.registerPopoverAction({
      id: 'vocab-lookup',
      label: '速查',
      badge: '词',
      when: (input) => input.kind === 'text' && input.quote.length <= 120,
      async onTrigger(input) {
        const res = await ctx.ai.complete(
          `请用${config.targetLang || '简体中文'}给出「${input.quote}」的精炼释义与 1 个双语例句。\n语境：${input.surroundingText}`,
          { useFastModel: config.useFastModel !== false }
        )
        return res.ok
          ? { title: '词汇卡片', markdown: res.text || '' }
          : { title: '调用失败', markdown: res.error || '请检查模型配置' }
      }
    })
  }
}
```

### 示例 2：流式 AI 问答面板与中断控制（`ctx.ai.stream`）

在右侧栏 / 手机端目录插件标签注册面板，实时流式输出全文要点，支持随时点击「停止生成」：

```js
module.exports = {
  onload(ctx) {
    let activeStream = null

    ctx.registerPanel({
      id: 'stream-brief',
      title: '流式精读摘要',
      placement: 'right-drawer',
      render(container, host) {
        const startBtn = document.createElement('button')
        startBtn.className = 'btn-primary btn-sm'
        startBtn.textContent = '生成当前页摘要'

        const stopBtn = document.createElement('button')
        stopBtn.className = 'btn-secondary btn-sm'
        stopBtn.textContent = '停止'
        stopBtn.disabled = true

        const output = document.createElement('pre')
        output.className = 'my-stream-output'

        startBtn.onclick = async () => {
          const doc = host.getActiveDoc()
          if (!doc) return host.showToast('请先打开一篇文档')
          const state = ctx.reader.getState()
          const text = await ctx.library.getDocumentText(doc.id, 12000)

          activeStream?.abort()
          output.textContent = '正在生成…'
          startBtn.disabled = true
          stopBtn.disabled = false

          activeStream = ctx.ai.stream(
            `当前页码 ${state.currentPage}，请提炼下文核心要点：\n\n${text}`,
            { temperature: 0.3 },
            {
              onDelta(_delta, accumulated) {
                output.textContent = accumulated
              },
              onDone() {
                startBtn.disabled = false
                stopBtn.disabled = true
                activeStream = null
              },
              onError(err) {
                output.textContent = `生成失败：${err}`
                startBtn.disabled = false
                stopBtn.disabled = true
                activeStream = null
              }
            }
          )
        }

        stopBtn.onclick = () => {
          activeStream?.abort()
          activeStream = null
          startBtn.disabled = false
          stopBtn.disabled = true
        }

        container.append(startBtn, stopBtn, output)
        return () => activeStream?.abort()
      }
    })
  }
}
```

### 示例 3：框选公式与图表视觉识图（`ai:vision`）

当用户用 <kbd>Alt</kbd>+拖拽或手机端「框选识别」选中公式、架构图或扫描页区域时，`input.kind` 为 `'capture'` 且附带 PNG `imageDataUrl`。声明 `ai:vision` 后可直接送入宿主视觉模型路由：

```js
module.exports = {
  onload(ctx) {
    ctx.registerPopoverAction({
      id: 'formula-latex',
      label: '提取公式',
      badge: '图',
      when: (input) => input.kind === 'capture' && Boolean(input.imageDataUrl),
      async onTrigger(input) {
        const res = await ctx.ai.complete(
          '请将图中数学公式还原为标准 LaTeX（使用 $$...$$），并一句话解释每个关键符号含义。',
          { imageDataUrl: input.imageDataUrl, temperature: 0.2 }
        )
        return res.ok
          ? { title: 'LaTeX 公式还原', markdown: res.text || '' }
          : { title: '识图失败', markdown: res.error || '请确认视觉模型已配置且支持图片输入' }
      }
    })
  }
}
```

### 示例 4：对接本机服务与二进制文件拉取（`network:fetch`）

`ctx.http.fetch` 对本机回环地址（`127.0.0.1`、`localhost`、`::1`）最高放行 **120,000 ms（2 分钟）** 超时，非常适合连接本地 AnkiConnect、Python FastAPI OCR / TTS、Whisper 等本地服务，并支持以 `base64` 拉取音频或图片：

```js
module.exports = {
  onload(ctx) {
    ctx.registerPopoverAction({
      id: 'send-to-local-ocr',
      label: '本地识别',
      when: (input) => input.kind === 'capture' && Boolean(input.imageDataUrl),
      async onTrigger(input) {
        const res = await ctx.http.fetch('http://127.0.0.1:8765/ocr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 90000,
          body: JSON.stringify({
            image: input.imageDataUrl,
            docTitle: input.docTitle,
            page: input.pageNumber
          })
        })
        if (!res.ok) return { title: '本地服务未响应', markdown: res.error || `HTTP ${res.status}` }
        const data = JSON.parse(res.body)
        return { title: '本地 OCR 结果', markdown: data.markdown || '' }
      }
    })
  }
}
```

如需播放本机 TTS 返回的音频或读取图片，可传入 `responseType: 'base64'`（支持最大 `4 MiB`），随后使用 `res.bodyBase64` 与 `res.contentType` 拼装 `data:${res.contentType};base64,${res.bodyBase64}`。

### 示例 5：跨文档检索、写回笔记与订阅事件（`library:read` + `notes:write` + `reader:control`）

声明书库、笔记与阅读器权限后，插件可直接写入带颜色的锚定批注、跨全文搜索，并在打开文档或翻页时响应事件：

```js
module.exports = {
  onload(ctx) {
    ctx.events.on('document:open', ({ doc }) => {
      ctx.ui.showToast(`正在阅读《${doc.title}》`)
    })

    ctx.registerPopoverAction({
      id: 'cite-and-note',
      label: '存为定义',
      when: (input) => input.kind === 'text' && input.quote.trim().length > 0,
      async onTrigger(input) {
        const hits = await ctx.library.searchChunks(input.docId, input.quote, 3)
        await ctx.notes.create({
          docId: input.docId,
          quoteText: input.quote,
          highlightColor: 'sky',
          markStyle: 'highlight',
          contentMd: `**核心术语**\n\n相关片段数：${hits.length}`
        })
        ctx.ui.showToast('已生成蓝色术语批注')
      }
    })
  }
}
```

---

## 四、扩展文档站与第三方漫画源

除常规 UI 与 AI 插件外，MoonBeam 还允许通过插件拓展 **文档站解析框架** 与 **在线漫画图源**。

### 扩展文档站框架（`sites:profile`）

原生默认内置 Sphinx；如需支持 Docusaurus、MkDocs、VitePress 等站点，在 `manifest.json` 声明 `sites:profile` 权限并指向框架画像 JSON：

```json
{
  "permissions": ["sites:profile"],
  "siteProfiles": ["profiles/my-docs.json"]
}
```

画像文件 `profiles/my-docs.json` 示例：

```json
{
  "id": "my-docs",
  "name": "My Docs Framework",
  "marker": "meta[name='generator'][content*='MyDocs']",
  "body": "article.doc-content",
  "remove": ".edit-link, .toc-drawer",
  "tree": ".sidebar nav a",
  "adapter": "profiles/my-docs-adapter.js"
}
```

对于依赖客户端渲染的站点，可在画像中补充 `browser` 字段（`mode`、`readySelector`、`settleMs`、`expandSelector`），由宿主隔离浏览器渲染后再提取正文与目录。

### 添加第三方漫画源

接入第三方漫画源提供两条路径：

- **轻量自定义规则（免打包插件）**：在「漫画源 → 图源 → 添加 → 自定义规则」直接导入 JSON 选择器规则、JS 规则或托管的订阅链接，适合快速分享个人规则；格式示例见 [漫画导入与漫画源](./comics)。
- **插件图源（`comics:source`）**：适合需要鉴权表单、复杂接口签名或随插件市场分发的图源。在 `manifest.json` 声明 `comics:source` 与 `comicSources` 数组：

```json
{
  "permissions": ["comics:source"],
  "comicSources": ["sources/my-source.json"]
}
```

图源描述 `sources/my-source.json`：

```json
{
  "id": "my-comic-site",
  "name": "示例图源",
  "urlPatterns": ["^https?://example\\.com/comic/"],
  "adapter": "sources/adapter.js",
  "defaultDirection": "rtl",
  "rateLimitMs": 300,
  "authFields": [
    { "key": "apiKey", "label": "API Key", "type": "password", "secret": true }
  ]
}
```

适配器脚本 `sources/adapter.js` 运行于隔离沙盒，由宿主加密保管凭据并转发网络请求：

```js
module.exports = {
  match(url) {
    return /^https?:\/\/example\.com\/comic\//i.test(url)
  },
  async search(query, page, ctx) {
    const res = await ctx.fetchJson(`https://example.com/api/search?q=${encodeURIComponent(query)}&page=${page}`)
    return { items: res.data.items, page, hasNextPage: Boolean(res.data.hasNext) }
  },
  async fetchSeries(url, ctx) {
    const res = await ctx.fetchText(url)
    const doc = ctx.parseHtml(res.text)
    return { title: doc.querySelector('h1')?.textContent?.trim() || '', chapters: [] }
  },
  async fetchChapterPages(chapter, _seriesUrl, ctx) {
    const res = await ctx.fetchJson(chapter.sourceUrl)
    return res.data.pages.map((p, i) => ({ url: p, name: `page-${i + 1}` }))
  }
}
```

---

## 五、跨端适配与主题样式

编写 `styles.css` 时请声明 `ui:styles` 权限并直接使用 MoonBeam 内置主题变量，即可自动适配 5 套纸张预设与浅/深色切换：

```css
.my-stream-output {
  margin: 10px 0 0;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-primary);
  white-space: pre-wrap;
  word-break: break-word;
  max-width: 100%;
}
```

### 跨端注意要点

- **拒绝溢出宽度**：在 Android 小屏与桌面窄侧栏下，避免对面板容器写死宽像素，优先使用 `width: 100%; max-width: 100%; box-sizing: border-box;`。
- **使用宿主辅助按钮类**：设置弹窗与插件面板中可直接复用 `btn-primary` / `btn-secondary`、`btn-sm`、`form-input`、`form-textarea` 与 `plugin-badge`。
- **平台条件分支**：桌面与 Android 逻辑存在差异时，结合 `ctx.platform === 'android'` 判断，避免硬依赖浏览器桌面 API。

---

## 六、本地调试与打包安装

:::steps
- **压缩打包** | 将 `manifest.json`、`main.js` 及用到的 `styles.css`、`cover.webp` 直接打入 `.zip`（支持顶层单层子目录包装）
- **本地安装** | 打开「设置 → 插件 → 本地安装 ZIP 插件」导入压缩包，桌面端与 Android 端操作一致
- **即时生效** | 启用开关即刻重载插件运行时；修改代码后重新导入同 ID `.zip` 即可覆盖刷新，原 `ctx.storage` 配置保留不变
- **快速排错** | 若卡片显示红色加载异常，检查 `manifest.json` 的 `id` 正则、安全相对路径及是否遗漏权限声明
:::

---

## 七、发布至社区插件市场

MoonBeam 采用「开发者独立仓库 + 中央索引聚合（[MoonBeam-Plugins](https://github.com/yelle233/MoonBeam-Plugins)）」架构，**无需向 MoonBeam 主仓库提交代码或 PR**：

:::steps
- **推送公开仓库** | 将插件源码置于 GitHub 公开仓库根目录，推荐在 GitHub Release 中上传构建好的 `.zip` 安装包
- **仓库直装自测** | 在 MoonBeam「插件市场 → 社区市场」输入 `owner/repo` 点击「仓库安装」验证远程拉取与更新升级
- **提交索引收录** | 在社区市场点击 **提交插件**，或打开 [MoonBeam-Plugins 提交表单](https://github.com/yelle233/MoonBeam-Plugins/issues/new?template=submit-plugin.yml) 填写仓库信息
- **自动校验与同步** | GitHub Actions 自动校验清单、分类、平台与封面后生成收录 PR；合入后每 6 小时自动同步最新 Release 版本与下载地址
:::
