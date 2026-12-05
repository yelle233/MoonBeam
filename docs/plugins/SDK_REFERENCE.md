# MoonBeam Plugin SDK v1 接口参考文档

MoonBeam（月光）的插件使用统一的 Web 渲染层。现有桌面端支持 Windows、macOS 和 Linux，Android 客户端仍在开发中。用 `platforms` 声明插件适配的平台。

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

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 是 | 全局唯一标识，2-63 位，仅允许小写字母、数字及 `.` `_` `-` |
| `name` | `string` | 是 | 插件显示名称（不超过 80 字符） |
| `version` | `string` | 是 | 语义化版本号（如 `1.0.0`） |
| `description` | `string` | 是 | 简短功能描述 |
| `author` | `string` | 是 | 作者名称或 GitHub 用户名 |
| `minAppVersion` | `string` | 否 | 最低兼容的 MoonBeam 版本号 |
| `isDesktopOnly` | `boolean` | 否 | 旧版桌面兼容性标记。新插件使用 `platforms` |
| `main` | `string` | 否 | 入口文件名，默认为 `main.js`（仅允许安全相对路径） |
| `styles` | `string` | 否 | 样式文件名，如 `styles.css` |
| `permissions` | `string[]` | 是 | 插件声明的权限清单，见第 2 节 |
| `homepage` | `string` | 否 | 主页或源码仓库 HTTPS 地址 |
| `categories` | `string[]` | 否 | `functionality` 功能拓展、`appearance` 外观样式、`entertainment` 休闲娱乐、`productivity` 效率提升 |
| `platforms` | `string[]` | 否 | `windows`、`macos`、`linux`、`android`（Android 客户端开发中） |
| `cover` | `string` | 否 | 插件包中的 PNG、JPEG 或 WebP 相对路径，最大 512 KiB |

市场索引接受同样的 `categories` 和 `platforms`，并可用 `coverUrl` 指定 GitHub Raw 或 jsDelivr 上的公开 HTTPS 封面。旧索引中可识别的用途标签和桌面标记仍会参与筛选。平台为兼容性声明，官方收录或审核不保证社区插件的稳定性或安全性。

---

## 2. 权限与安全模型

MoonBeam 安装与加载插件时遵循**最小权限原则**：
- 插件调用未在 `manifest.json` 中声明的扩展点会抛出权限错误并被隔离，不影响主应用运行。
- 用户可随时在「设置 → 插件市场」开启**安全模式**，一键停用所有第三方插件扩展。
- **密钥零暴露**：插件无法读取用户的 `settings.json` 或明文大模型 `API Key`，AI 请求一律经 `ctx.ai.complete()` 由宿主代理执行。
- **XSS 防护**：`markdown:transform` 返回的 HTML 仍会经过 MoonBeam 内置的 `sanitizeHtml` 净化器，过滤 `<script>`、`on*` 事件和危险 URI。

可用权限标识：
- `ui:popover`：注册划词/框选浮窗动作按钮
- `ui:panel`：注册右侧抽屉或插件设置自定义面板
- `ui:styles`：注入 `styles.css` 扩展样式
- `ui:commands`：注册命令动作
- `markdown:transform`：Markdown 预处理、自定义代码块、HTML 后处理
- `notes:export`：注册自定义笔记导出格式
- `network:fetch`：通过宿主代理发送免 CORS HTTP/HTTPS 请求
- `ai:chat`：通过宿主 AI 网关请求补全结果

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
   - `input`: `{ kind: 'text' | 'capture', quote, docId, docTitle, surroundingText }`
   - 返回值可为 `string` 或 `{ title?, markdown? }`，直接渲染在划词悬浮卡片中。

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

### 3.2 宿主原语

- **`ctx.storage.get() / ctx.storage.set(data)`**：按 `pluginId` 隔离持久化 JSON 配置。
- **`ctx.http.fetch(url, init?)`**（需 `network:fetch`）：返回 `{ ok, status, body, error? }`，免受渲染层 CORS 限制。
- **`ctx.ai.complete(prompt, options?)`**（需 `ai:chat`）：`options = { systemPrompt?, useFastModel? }`，返回 `{ ok, text?, error? }`。
- **`ctx.ui.showToast(msg)`**：弹出非阻塞状态提示。
- **`ctx.utils.escapeHtml(text)`**：安全转义 HTML 文本。

---

## 4. 跨端样式规范（CSS 变量）

编写 `styles.css` 时请复用 MoonBeam 主题变量，即可自动适配浅色/深色主题与用户强调色：

- `--bg-app`、`--bg-paper`、`--bg-elevated`、`--bg-muted`、`--bg-hover`
- `--text-primary`、`--text-secondary`、`--text-muted`
- `--border-subtle`、`--border-strong`
- `--accent`、`--accent-soft`、`--accent-ring`、`--accent-text`
- `--danger`、`--danger-soft`

避免硬编码固定像素宽度超出父容器，确保在 Android 小屏与桌面窄侧栏下自适应换行。
