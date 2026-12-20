# SDK v2 接口参考

面向插件开发者的完整接口字典，所有字段、权限与参数均以 MoonBeam `v1.0.8` 运行时（桌面 Electron 与 Android Kotlin 壳一致）为准。

---

## `manifest.json` 校验规范

| 字段 | 类型 | 必填 | 校验规则与说明 |
| :--- | :--- | :---: | :--- |
| `id` | `string` | 是 | 全局唯一 ID，仅允许 `a-z`、`0-9`、`.`、`_`、`-`，正则 `/^[a-z0-9][a-z0-9._-]{1,62}$/`（2–63 位） |
| `name` | `string` | 是 | 插件显示名称，1–80 字符 |
| `version` | `string` | 是 | 语义化版本号（如 `2.0.0`），用于比较社区/GitHub 更新 |
| `description` | `string` | 是 | 简短功能描述，最长 280 字符 |
| `author` | `string` | 是 | 作者名或 GitHub ID |
| `permissions` | `string[]` | 是 | 权限清单数组；仅允许下表定义的 14 个标准标识 |
| `minAppVersion` | `string` | 否 | 最低兼容版本，如 `1.0.8` |
| `main` | `string` | 否 | 入口脚本相对路径，默认 `main.js`（允许 `./main.js`，禁止 `..` 路径穿越） |
| `styles` | `string` | 否 | 样式文件相对路径，如 `styles.css` |
| `siteProfiles` | `string[]` | 否 | 文档站框架画像 JSON 相对路径数组（最多 16 项），需同时声明 `sites:profile` |
| `comicSources` | `string[]` | 否 | 在线漫画图源 JSON 相对路径数组（最多 16 项），需同时声明 `comics:source` |
| `cover` | `string` | 否 | 包内 PNG / JPEG / WebP 相对路径，单张不超过 `512 KiB` |
| `categories` | `string[]` | 否 | `functionality` · `appearance` · `entertainment` · `productivity` |
| `platforms` | `string[]` | 否 | `windows` · `macos` · `linux` · `android` |
| `isDesktopOnly` | `boolean` | 否 | 旧版兼容性字段；新插件统一使用 `platforms` |
| `homepage` | `string` | 否 | 公开 HTTPS 主页或源码仓库地址 |

> [!note] 市场索引补充字段
> 社区索引 `registry.json` 支持与包外托管的 `coverUrl`（GitHub Raw / jsDelivr 公开 HTTPS 图片），若未提供则回退至包内 `cover`。

---

## 14 项权限完整字典

| 权限标识 | 授权后可调用的 API / 扩展能力 |
| :--- | :--- |
| `ui:popover` | `ctx.registerPopoverAction(...)` |
| `ui:panel` | `ctx.registerPanel(...)` |
| `ui:styles` | 自动注入 `manifest.styles` 指向的 CSS 样式表 |
| `ui:commands` | `ctx.registerCommand(...)` |
| `markdown:transform` | `ctx.registerMarkdownPreprocessor` · `ctx.registerCodeBlockRenderer` · `ctx.registerHtmlPostprocessor` |
| `notes:export` | `ctx.registerNoteExporter(...)` |
| `network:fetch` | `ctx.http.fetch(url, init?)` |
| `ai:chat` | `ctx.ai.complete(prompt, options?)` · `ctx.ai.stream(prompt, options?, callbacks?)` |
| `ai:vision` | 在 `ctx.ai.complete` / `ctx.ai.stream` 中传入 `imageDataUrl`（同时需声明 `ai:chat`） |
| `library:read` | `ctx.library.*` · `ctx.notes.list(docId?)` |
| `notes:write` | `ctx.notes.create` · `ctx.notes.update` · `ctx.notes.delete` |
| `reader:control` | `ctx.reader.*` · `ctx.events.on(...)` |
| `sites:profile` | 通过 `manifest.siteProfiles` 注册文档站框架画像与解析脚本 |
| `comics:source` | 通过 `manifest.comicSources` 注册在线漫画图源与沙盒适配器 |

---

## 入口函数与生命周期

```js
module.exports = {
  async onload(ctx) {},
  onunload() {}
}
```

宿主亦支持直接导出 `module.exports = function activate(ctx) { return () => cleanup() }`。

- **加载回滚**：`onload(ctx)` 期间任意步骤抛错时，宿主会立刻清理该插件已注册的监听器、流式请求与 DOM 样式标签，并将错误信息展示在插件卡片上，不污染全局。
- **并发防抖**：连续切换插件启用状态时按序列号丢弃过时加载，确保状态一致。

---

## 扩展点 API

### `ctx.registerPopoverAction(def)`

需权限 `ui:popover`。在划词气泡或框选弹窗中追加动作按钮：

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `id` | `string` | 动作 ID（宿主自动拼接为 `pluginId:id`） |
| `label` | `string` | 按钮文字 |
| `badge` | `string?` | 可选简短徽标 |
| `when` | `(input) => boolean` | 可选显示条件 |
| `onTrigger` | `(input) => Promise<Result \| string \| void>` | 返回字符串或 `{ title?, markdown? }` 即就地弹出卡片渲染结果 |

`input` 参数结构：

| 属性 | 类型 | 说明 |
| :--- | :--- | :--- |
| `kind` | `'text' \| 'capture'` | 文本划词或框选截图 |
| `quote` | `string` | 选中文本（截图时通常为空串） |
| `docId` | `string` | 当前文档 ID |
| `docTitle` | `string` | 当前文档标题 |
| `surroundingText` | `string` | 原文附近上下文片段 |
| `pageNumber` | `number?` | PDF 场景下的页码 |
| `imageDataUrl` | `string?` | 框选识图场景下的 PNG Data URL |

### `ctx.registerPanel(def)`

需权限 `ui:panel`。

- `def`: `{ id, title, placement?: 'right-drawer' | 'settings', render(container, host) }`
- `placement: 'right-drawer'`（默认）：显示在桌面右侧栏与手机端目录「插件」标签。
- `placement: 'settings'`：点击「设置 → 插件」卡片设置图标后打开的独立弹窗。
- `host` 对象提供：`getActiveDoc()`、`getNotes()`、`showToast(msg)`。
- 若 `render` 返回函数 `() => void`，面板替换或关闭弹窗时会自动执行清理。

### Markdown 与导读钩子

需权限 `markdown:transform`（所有输出结果均经过宿主 `sanitizeHtml` XSS 净化）：

- `ctx.registerMarkdownPreprocessor((markdown: string) => string)`
- `ctx.registerCodeBlockRenderer({ lang: string, render: (code: string) => string | null | undefined })`
- `ctx.registerHtmlPostprocessor((html: string) => string)`

### `ctx.registerNoteExporter(def)` 与 `ctx.registerCommand(def)`

- **笔记导出**（需 `notes:export`）：`{ id, label, extension, format: ({ doc, notes }) => Promise<string> | string }`
- **插件命令**（需 `ui:commands`）：`{ id, title, run: (host) => Promise<void> | void }`

---

## SDK v2 核心上下文原语

### 元信息与基础工具

| 属性 / 方法 | 权限 | 说明 |
| :--- | :--- | :--- |
| `ctx.sdkVersion` | — | 返回 `'2.0'` |
| `ctx.platform` | — | `'windows' \| 'macos' \| 'linux' \| 'android'` |
| `ctx.storage.get()` | — | 异步读取当前插件私有配置对象 |
| `ctx.storage.set(data)` | — | 异步保存当前插件私有 JSON 配置 |
| `ctx.ui.showToast(msg)` | — | 显示非阻塞轻提示 |
| `ctx.utils.escapeHtml(text)` | — | HTML 特殊字符安全转义 |

### `ctx.http.fetch(url, init?)`

需权限 `network:fetch`，经由宿主主进程（桌面端 `net`）或 Android OkHttp 发起无 CORS 限制请求，自动遵循系统代理，回环地址直连：

| 参数 / 返回字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `init.method` | `string?` | HTTP 方法，默认 `GET` |
| `init.headers` | `Record<string, string>?` | 自定义请求头 |
| `init.body` | `string?` | 字符串请求体 |
| `init.timeoutMs` | `number?` | 超时毫秒数（默认 `15000`；本机回环 `127.0.0.1`/`localhost`/`::1` 上限 `120000`，公网地址上限 `30000`） |
| `init.responseType` | `'text' \| 'base64'?` | 设为 `'base64'` 可读取最大 `4 MiB` 二进制响应体 |
| 返回对象 | `object` | `{ ok, status, body, bodyBase64?, contentType?, headers?, error? }` |

### `ctx.ai.complete` 与 `ctx.ai.stream`

需权限 `ai:chat`；当 `options.imageDataUrl` 非空时额外要求 `ai:vision`：

- `options`: `{ systemPrompt?, useFastModel?, imageDataUrl?, temperature?, maxTokens? }`
- `ctx.ai.complete(prompt, options?)` 返回 `Promise<{ ok: boolean, text?: string, error?: string }>`
- `ctx.ai.stream(prompt, options?, callbacks?)` 返回 `{ requestId, abort(), promise }`
  - `callbacks`: `{ onDelta?(delta, accumulated), onDone?(fullText), onError?(error) }`
  - 支持省略 `options` 直接 `ctx.ai.stream(prompt, callbacks)`
  - 插件卸载时未结束的请求会自动 `abort()`

### `ctx.library`（需 `library:read`）

| 方法 | 说明 |
| :--- | :--- |
| `listDocuments()` | 异步返回全部文档元数据 `DocumentRecord[]` |
| `getActiveDocument()` | 同步返回当前打开文档 `DocumentRecord \| null` |
| `getDocumentChunks(docId)` | 异步返回已建立索引的分段 `DocChunk[]` |
| `getDocumentText(docId, maxChars = 200000)` | 异步拼接文档全文（允许范围 `1000–500000` 字符） |
| `searchChunks(docId, query, limit = 10)` | 调用宿主索引检索相关正文片段（`limit` 上限 `50`） |

### `ctx.notes`（读取需 `library:read`，写操作需 `notes:write`）

| 方法 | 权限 | 说明 |
| :--- | :--- | :--- |
| `list(docId?)` | `library:read` | 返回指定或当前文档的全部笔记 `NoteRecord[]` |
| `create(input)` | `notes:write` | 新建笔记；`input`: `{ docId?, anchor?, quoteText?, imagePath?, highlightColor?, markStyle?, contentMd }` |
| `update(noteId, patch)` | `notes:write` | 更新 `contentMd` / `highlightColor`（8 色之一）/ `markStyle`（`'highlight' \| 'underline'`） |
| `delete(noteId)` | `notes:write` | 删除笔记并同步触发对应事件 |

`highlightColor` 可选值：`amber` · `bamboo` · `sky` · `coral` · `lavender` · `teal` · `sunset` · `graphite`。

### `ctx.reader`（需 `reader:control`）

| 方法 | 返回 / 行为 |
| :--- | :--- |
| `getState()` | `{ docId, title, format, currentPage, totalPages }` |
| `openDocument(docId)` | 异步跳转打开书库中指定文档 |
| `jumpToPage(page)` | PDF 阅读器跳转至目标页码 |
| `jumpToNote(noteId)` | 滚回目标批注所在位置并闪烁高亮 |
| `scrollToText(query)` | 触发文档内搜索定位匹配原文 |

### `ctx.events.on(event, listener)`（需 `reader:control`）

返回取消订阅函数 `() => void`，插件卸载时也会被宿主统一注销。支持全部 7 类事件：

| 事件名 | Payload 类型 |
| :--- | :--- |
| `document:open` | `{ doc: DocumentRecord }` |
| `document:close` | `{ docId: string }` |
| `selection:change` | `PopoverPluginActionInput \| null` |
| `note:create` | `{ note: NoteRecord }` |
| `note:update` | `{ note: NoteRecord }` |
| `note:delete` | `{ noteId: string, docId: string \| null }` |
| `page:change` | `{ docId: string, page: number, totalPages: number }` |

---

## 文档站与漫画源扩展规范

### `SiteProfile`（需 `sites:profile`）

| 字段 | 说明 |
| :--- | :--- |
| `id` / `name` | 画像唯一标识与显示名称 |
| `marker` / `body` | 站点识别选择器与正文容器选择器 |
| `remove` / `callouts` | 需剔除的噪点元素与提示块选择器 |
| `tree` / `sidebar` / `next` / `title` | 目录树、侧栏、下一页链接与页面标题选择器 |
| `browser` | 可选渲染配置：`{ mode, readySelector?, settleMs?, expandSelector? }` |
| `adapter` | 适配器 `.js` 脚本相对路径，负责页面枚举与导航解析 |

### `ComicSourceProfile`（需 `comics:source`）

| 字段 | 说明 |
| :--- | :--- |
| `id` / `name` | 图源唯一标识与显示名称 |
| `urlPatterns` | 匹配漫画详情链接的正则表达式数组 |
| `adapter` | 沙盒适配器 `.js` 脚本相对路径，导出 `match`、`fetchSeries`、`fetchChapterPages`，可选 `search` / `browse` |
| `authFields` | 可选认证字段定义数组（`key`、`label`、`type`、`secret`），由宿主加密保管 |
| `defaultDirection` | 默认翻页方向：`'rtl'` 或 `'ltr'` |
| `rateLimitMs` / `headers` | 请求限流间隔（毫秒）与默认请求头 |

适配器运行时传入的 `ComicSourceContext` 提供：`fetchText(url, init?)`、`fetchJson(url, init?)`、`parseHtml(html)`、`parseXml(xml)`、`resolveUrl(baseUrl, ref)`、`encodeBase64(text)`、`detectChallenge(status, headers, bodyText)`、`getAuth(sourceId?)` 与可选 `renderPage`。

---

## 主题 CSS 变量列表

```css
/* 背景与纸面层级 */
--bg-app, --bg-paper, --bg-elevated, --bg-muted, --bg-hover

/* 文本与边框 */
--text-primary, --text-secondary, --text-muted
--border-subtle, --border-strong

/* 强调色与状态 */
--accent, --accent-soft, --accent-ring, --accent-text
--danger, --danger-soft
```

---

## SDK v1 迁移与兼容性

- 现有 SDK v1 插件无需改动即可继续在 `v1.0.8` 及以上版本桌面与 Android 端加载运行。
- 如需接入新能力：升级 `minAppVersion` 至 `"1.0.8"`，在 `platforms` 中按需补充 `"android"`，并将新增的 `ai:vision`、`library:read`、`notes:write`、`reader:control` 填入 `permissions`。
