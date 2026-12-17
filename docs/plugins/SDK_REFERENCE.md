# MoonBeam Plugin SDK v2 接口参考文档

MoonBeam（月光）的插件使用统一的 Web 渲染层，覆盖 Windows、macOS、Linux 桌面端与 Android 客户端（100% 向下兼容 SDK v1 插件）。用 `platforms` 声明插件适配的平台。

---

## 1. 插件包目录结构

每个插件位于独立目录，最少包含以下文件：

```text
my-plugin/
├── manifest.json   # 必需：插件元数据、权限声明与入口定义
├── main.js         # 必需：入口脚本（CommonJS `module.exports = { onload(ctx) {}, onunload() {} }`）
└── styles.css      # 可选：自定义样式（需声明 `ui:styles` 权限）
```

### `manifest.json` 字段规范

| 字段            | 类型       | 必填 | 说明                                                                                                                |
| --------------- | ---------- | ---- | ------------------------------------------------------------------------------------------------------------------- |
| `id`            | `string`   | 是   | 全局唯一标识，2-63 位，仅允许小写字母、数字及 `.` `_` `-`                                                           |
| `name`          | `string`   | 是   | 插件显示名称（不超过 80 字符）                                                                                      |
| `version`       | `string`   | 是   | 语义化版本号（如 `1.0.0`）                                                                                          |
| `description`   | `string`   | 是   | 简短功能描述                                                                                                        |
| `author`        | `string`   | 是   | 作者名称或 GitHub 用户名                                                                                            |
| `minAppVersion` | `string`   | 否   | 最低兼容的 MoonBeam 版本号                                                                                          |
| `isDesktopOnly` | `boolean`  | 否   | 旧版桌面兼容性标记。新插件使用 `platforms`                                                                          |
| `main`          | `string`   | 否   | 入口文件名，默认为 `main.js`（仅允许安全相对路径）                                                                  |
| `styles`        | `string`   | 否   | 样式文件名，如 `styles.css`                                                                                         |
| `siteProfiles`  | `string[]` | 否   | 桌面端文档站框架画像 JSON 路径列表（仅允许安全相对路径，最多 16 个；非空时 `permissions` 必须包含 `sites:profile`） |
| `permissions`   | `string[]` | 是   | 插件声明的权限清单，见第 2 节                                                                                       |
| `homepage`      | `string`   | 否   | 主页或源码仓库 HTTPS 地址                                                                                           |
| `categories`    | `string[]` | 否   | `functionality` 功能拓展、`appearance` 外观样式、`entertainment` 休闲娱乐、`productivity` 效率提升                  |
| `platforms`     | `string[]` | 否   | `windows`、`macos`、`linux`、`android`                                                                              |
| `cover`         | `string`   | 否   | 插件包中的 PNG、JPEG 或 WebP 相对路径，最大 512 KiB                                                                 |

市场索引接受同样的 `categories` 和 `platforms`，并可用 `coverUrl` 指定 GitHub Raw 或 jsDelivr 上的公开 HTTPS 封面。旧索引中可识别的用途标签和桌面标记仍会参与筛选。平台为兼容性声明，官方收录或审核不保证社区插件的稳定性或安全性。

---

## 2. 权限与安全模型

MoonBeam 安装与加载插件时遵循**最小权限原则**：
- 插件调用未在 `manifest.json` 中声明的扩展点会抛出权限错误并被隔离，不影响主应用运行。
- 用户可随时在「设置 → 插件市场」开启**安全模式**，一键停用所有第三方插件扩展。
- **密钥零暴露**：插件无法读取用户的 `settings.json` 或明文大模型 `API Key`，AI 请求一律经 `ctx.ai.complete()` 由宿主代理执行。
- **XSS 防护**：`markdown:transform` 返回的 HTML 仍会经过 MoonBeam 内置的 `sanitizeHtml` 净化器，过滤 `<script>`、`on*` 事件和危险 URI。

可用权限标识（共 13 项）：
- `ui:popover`：注册划词/框选浮窗动作按钮
- `ui:panel`：注册右侧抽屉或插件设置自定义面板
- `ui:styles`：注入 `styles.css` 扩展样式
- `ui:commands`：注册命令动作
- `markdown:transform`：Markdown 预处理、自定义代码块、HTML 后处理
- `notes:export`：注册自定义笔记导出格式
- `network:fetch`：通过宿主代理发送免 CORS HTTP/HTTPS 请求（支持本机服务长超时与二进制 Base64 响应）
- `ai:chat`：通过宿主 AI 网关发起同步或流式问答补全
- `ai:vision`：允许在 AI 请求中附带截图/图片（`imageDataUrl`），走宿主视觉模型路由
- `library:read`：读取书架文档列表、文档全文索引片段、全文搜索与笔记列表
- `notes:write`：在文档中新建、修改或删除阅读笔记与批注高亮
- `reader:control`：读取阅读状态、打开文档、跳转页码/笔记/文本，以及订阅生命周期事件
- `sites:profile`：挂载第三方文档站框架扩展（仅桌面端生效；通过画像 JSON 与 `adapter` 适配器脚本在导入工作线程扩展文档站支持）

---

## 3. 生命周期与 `PluginContext` (`ctx`) API

入口 `main.js` 导出 `{ onload(ctx), onunload() }`（或默认导出 `function activate(ctx)`）：

```js
module.exports = {
  async onload(ctx) {
    // 使用 ctx 注册扩展点
  },
  onunload() {
    // 可选清理逻辑
  }
}
```

### 3.1 扩展点方法

1. **`ctx.registerPopoverAction(def)`**（需 `ui:popover`）
   - `def`: `{ id, label, badge?, when?(input), onTrigger(input) }`
   - `input`: `{ kind: 'text' | 'capture', quote, docId, docTitle, surroundingText, pageNumber?, imageDataUrl? }`
   - 返回值可为 `string` 或 `{ title?, markdown? }`，直接渲染在划词悬浮卡片中。框选识图模式下 `imageDataUrl` 会附带选区 PNG 的 Data URL，配合 `ai:vision` 权限可直接调用视觉模型或发往本地 Python OCR 服务。

2. **`ctx.registerPanel(def)`**（需 `ui:panel`）
   - `def`: `{ id, title, placement?: 'right-drawer' | 'settings', render(container, host) }`
   - `host`: `{ getActiveDoc(), getNotes(), showToast(msg) }`
   - 使用 `placement: 'settings'` 后，用户可从「设置 → 插件」中对应插件的设置图标打开独立弹窗。用 `ctx.storage.get()` 和 `ctx.storage.set(data)` 读取和保存参数。
   - `render` 可以返回清理函数，在面板替换或弹窗关闭时移除监听器和定时器。

3. **Markdown Hooks**（需 `markdown:transform`）
   - `ctx.registerMarkdownPreprocessor((markdown) => string)`
   - `ctx.registerCodeBlockRenderer({ lang, render: (code) => string | null })`
   - `ctx.registerHtmlPostprocessor((html) => string)`

4. **`ctx.registerNoteExporter(def)`**（需 `notes:export`）
   - `def`: `{ id, label, extension, format: ({ doc, notes }) => Promise<string> | string }`

5. **`ctx.registerCommand(def)`**（需 `ui:commands`）
   - `def`: `{ id, title, run: (host) => Promise<void> | void }`

### 3.2 宿主原语与 SDK v2 进阶能力

- **元信息**：`ctx.sdkVersion`（当前为 `'2.0'`）、`ctx.platform`（`'windows' | 'macos' | 'linux' | 'android'`）。
- **`ctx.storage.get() / ctx.storage.set(data)`**：按 `pluginId` 隔离持久化 JSON 配置。
- **`ctx.http.fetch(url, init?)`**（需 `network:fetch`）：
  - `init`: `{ method?, headers?, body?, timeoutMs?, responseType?: 'text' | 'base64' }`
  - 超时限制：默认 15s；请求本机回环地址（`127.0.0.1` / `localhost` / `::1`，如本地 Python FastAPI、AnkiConnect、OCR/Whisper 服务）最高可设 **120,000 ms（2 分钟）**，公网地址最高 30,000 ms。
  - 返回 `{ ok, status, body, bodyBase64?, contentType?, headers?, error? }`；当 `responseType: 'base64'` 时支持最大 4 MiB 二进制回传。
- **`ctx.ai.complete(prompt, options?)`**（需 `ai:chat`；传 `imageDataUrl` 时另需 `ai:vision`）：
  - `options`: `{ systemPrompt?, useFastModel?, imageDataUrl?, temperature?, maxTokens? }`
  - 返回 `{ ok, text?, error? }`。
- **`ctx.ai.stream(prompt, options?, callbacks?)`**（需 `ai:chat`；传 `imageDataUrl` 时另需 `ai:vision`）：
  - `callbacks`: `{ onDelta?(delta, accumulated), onDone?(fullText), onError?(error) }`
  - 返回 `{ requestId, abort(), promise }`；插件卸载时未完成的流会自动中止。
- **`ctx.library`**（需 `library:read`）：
  - `listDocuments()`：返回书架文档列表；
  - `getActiveDocument()`：返回当前打开文档；
  - `getDocumentChunks(docId)` / `getDocumentText(docId, maxChars?)`：读取文档已索引文本片段或合并正文；
  - `searchChunks(docId, query, limit?)`：调用宿主索引检索匹配片段。
- **`ctx.notes`**：
  - `list(docId?)`（需 `library:read`）：读取当前或指定文档笔记；
  - `create(input)` / `update(noteId, patch)` / `delete(noteId)`（需 `notes:write`）：增删改阅读笔记并实时刷新阅读器高亮与笔记栏。
- **`ctx.reader`**（需 `reader:control`）：
  - `getState()`：返回 `{ docId, title, format, currentPage, totalPages }`；
  - `openDocument(docId)`：打开指定文档；
  - `jumpToPage(page)` / `jumpToNote(noteId)` / `scrollToText(query)`：在当前阅读器中导航定位。
- **`ctx.events.on(event, listener)`**（需 `reader:control`）：
  - 返回取消订阅函数，插件卸载时也会自动清理全部监听器；
  - 支持事件：`document:open`、`document:close`、`selection:change`、`note:create`、`note:update`、`note:delete`、`page:change`。
- **`ctx.ui.showToast(msg)`**：弹出非阻塞状态提示。
- **`ctx.utils.escapeHtml(text)`**：安全转义 HTML 文本。

---

## 3.3 文档站框架画像扩展（`sites:profile` + `siteProfiles`，仅桌面端）

MoonBeam 桌面端核心仅原生内置 **Sphinx**（Android 端暂不支持文档站）。其他文档框架（如 Docusaurus、VitePress、MkDocs、GitBook 或自定义文档站）通过插件包的 `siteProfiles` 挂载画像 JSON 与 CommonJS `.js` 适配器脚本（与普通插件共享启用/停用及安全模式约束）：

- **包校验与生命周期**：插件包须包含合法 `main.js`、`manifest.json`，并在 `permissions` 中声明 `sites:profile`；每个画像 JSON 及其引用的 `adapter` 脚本（安全的相对 `.js` 路径）大小均不得超过 **512 KiB**。开启「安全模式」或停用插件后，第三方站点画像与适配器脚本自动失效（内置 Sphinx 保持可用；宿主在解析文档站时不执行 `main.js`）。
- **画像 JSON 字段契约**：
  - **必填字段**：`id`（2-63 位，不能使用保留字 `sphinx`）、`marker`（入口识别 CSS 选择器）、`body`（正文容器选择器）、`adapter`（安全的相对 `.js` 适配器路径）。
  - **可选字段**：`name`、`remove`（剔除选择器，默认剔除 `script, style, template, noscript, form, iframe, object, embed, svg, math, nav, aside`）、`callouts`（提示框选择器，宿主映射为 `.mb-callout`）、`tree` / `sidebar` / `next` / `title`（对应覆盖或透传给适配器参考）、`browser`（`{ mode: "static" | "structure" | "auto" | "render", readySelector?, settleMs?, expandSelector? }`，`settleMs` 限 `0–5000`）。
- **适配器脚本契约（CommonJS `.js`）**：
  - 站点页面枚举、版本/语言作用域控制及侧栏提取均在 `adapter` 脚本的 `readSite(ctx)` 中实现。宿主会在桌面端导入 Worker 线程中传入 `(module, exports, host)` 加载 `adapter` 脚本，并调用导出接口 `readSite(ctx)`（支持 CommonJS `exports.readSite` 或默认导出 `{ readSite }`）。注意：`adapter` 运行在 Node 导入工作线程环境中，属于高信任扩展脚本。
  - 宿主注入 `host` 工具：`{ parseHTML, resolveSiteRef, readSitemapUrls, selectProfileBody, SidebarMerge, indexNavigation, pageKey, createHash }`。
  - `readSite(ctx)` 接收 `{ profile, source, home, homeResource, checkCancel?, renderPage? }`，返回站点描述对象：可包含 `source`、`entry`、`entryPath`、`paths`、`tree`、`mergeSidebar`、`scope`、`scopeOf`、`isExcluded`、`browserMode`、`browserOpts`、`pageUrl`、`readPage`、`resolve`、`resolvePage`、`pageExists`，以及页面级钩子 `readSidebar(doc, resolve)`、`fallbackBody(doc)`、`checkPageScope(doc, pagePath, hasPrior)`、`transformBody(body, doc)`。
  - 其中 `transformBody` 在宿主 HTML 白名单清洗之前执行，用于把框架/主题专属 DOM（如卡片、暗亮双图、提示框）标记为宿主白名单类名（`mb-card`、`mb-only-light`、`mb-only-dark`、`mb-callout`、`mb-callout-title`、`mb-callout-danger/warning/tip/important/info`），其余未授权类名、样式与属性仍由宿主统一剥离；网络同源限制、私网黑洞拦截、sitemap 同源检查与 HTML 清洗均由宿主强制执行。
  - `browser`（默认 `"static"`）：任一非 `"static"` 模式（`"structure" | "auto" | "render"`）会在入口识别失败或单页静态正文为空且无 `fallbackBody` 时按需触发无痕隔离渲染兜底；脚本无法放宽宿主的同源或私网隔离限制。

---

## 4. 跨端样式规范（CSS 变量）

编写 `styles.css` 时请复用 MoonBeam 主题变量，即可自动适配浅色/深色主题与用户强调色：

- `--bg-app`、`--bg-paper`、`--bg-elevated`、`--bg-muted`、`--bg-hover`
- `--text-primary`、`--text-secondary`、`--text-muted`
- `--border-subtle`、`--border-strong`
- `--accent`、`--accent-soft`、`--accent-ring`、`--accent-text`
- `--danger`、`--danger-soft`

避免硬编码固定像素宽度超出父容器，确保在 Android 小屏与桌面窄侧栏下自适应换行。
