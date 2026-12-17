# MoonBeam 在线漫画图源插件开发指南

MoonBeam 采用 **「内置标准协议 + 社区隔离插件」** 的在线漫画图源架构：
- **桌面端（Electron）** 与 **Android 端（WebView + Kotlin 原生层）** 共用同一套图源内核（`src/shared/comics/`），一份插件可在双端运行。
- 所有插件适配器脚本（`adapter.js`）均在**阴影隔离沙盒**中执行，不接入宿主 DOM、Node/Electron API 或本地文件系统，网络请求、认证凭据、图片校验与本地缓存全部由宿主安全托管。

---

## 1. 插件目录结构与 `manifest.json`

最小插件包目录结构如下：

```text
my-comic-source/
├── manifest.json          # 插件清单（必须）
├── main.js                # 常规 UI/命令入口（无 UI 扩展时导出空对象即可）
└── sources/
    ├── example.json       # 图源描述文件（ComicSourceProfile）
    └── example-adapter.js # 图源解析适配器（沙盒运行）
```

### `manifest.json` 关键字段

```jsonc
{
  "id": "community.example-comic",      // 2-63 位小写字母、数字或 ._-
  "name": "示例在线漫画图源",             // <= 80 字符
  "version": "1.0.0",                    // 语义化版本 X.Y.Z
  "description": "演示在线漫画图源适配器开发",
  "author": "Community",
  "main": "main.js",                     // 默认 main.js（需存在）
  "permissions": ["comics:source"],      // 声明 comicSources 时必须包含此权限
  "comicSources": ["sources/example.json"], // 最多 16 个安全相对 .json 路径
  "platforms": ["windows", "macos", "linux", "android"]
}
```

校验与打包限制：
- 声明 `comicSources` 时，`permissions` **必须**包含 `"comics:source"`，否则安装会被拒绝。
- `comicSources` 仅接受插件目录内的安全相对 `.json` 路径（禁止 `..`、绝对路径或盘符），最多 `16` 个。
- 若插件仅支持桌面端才设置 `"isDesktopOnly": true`；纯图源插件建议保持跨端兼容（不设置或为 `false`），以便 Android 端直接安装使用。
- 单个配置/脚本资产文件大小上限为 **512 KB**，ZIP 安装包总压缩体积上限为 **2 MB**（解压后不超过 **2 MB**）。

---

## 2. 图源配置 Schema（`sources/*.json`）

每个在 `comicSources` 中声明的 `.json` 文件对应一份 `ComicSourceProfile`：

```ts
// TypeScript Schema Reference (src/shared/plugins.ts)
interface ComicSourceProfile {
  id: string                        // 必填：2-63 位 [a-z0-9][a-z0-9._-]{1,62}
  name?: string                     // 可选：显示名称（<= 80 字符）
  urlPatterns: string[]             // 必填：1-16 条合法正则表达式字符串（每条 <= 512 字符）
  adapter: string                   // 必填：安全相对 .js 适配器路径（<= 512 KB）
  authFields?: ComicSourceAuthField[] // 可选：最多 16 个认证表单字段
  headers?: Record<string, string>  // 可选：最多 16 项默认请求头
  defaultDirection?: 'rtl' | 'ltr'  // 可选：默认翻页方向（日漫通常 'rtl'，条漫/美漫 'ltr'）
  rateLimitMs?: number              // 可选：请求节流间隔（ms，非负有限数字，上限钳制 60000）
}

interface ComicSourceAuthField {
  key: string                       // 必填：^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$
  label: string                     // 必填：表单显示标签（<= 80 字符）
  type?: 'text' | 'password' | 'textarea'
  secret?: boolean                  // 敏感字段标记（加密保存，UI 不回显明文）
  placeholder?: string              // 输入提示（<= 160 字符）
  required?: boolean
}
```

> **提示（SPA / 动态渲染页面）：** `ComicSourceProfile` 本身不包含 `browser` 配置块。若目标页面需要等待客户端 JavaScript 渲染，可在 `adapter.js` 中按需调用 `ctx.renderPage({ url, scopeOrigin, scopePrefix?, readySelector?, expandSelector?, settleMs? })`。

`headers` 校验规则：
- Header 名称禁止包含 `\r`、`\n` 或 `:`；Header 值禁止包含 `\r`、`\n`。
- 出站时宿主仅透传**5 个白名单请求头**（大小写不敏感匹配）：`Referer`、`User-Agent`、`Accept`、`Authorization`、`Cookie`。

---

## 3. 沙盒 `adapter.js` API 规范

### 3.1 沙盒环境与模块导出

适配器代码通过构造隔离函数执行，以下宿主全局符号已被显式遮蔽（值均为 `undefined`）：
`process`, `require`, `global`, `globalThis`, `window`, `document`, `fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `eval`, `Function`。

适配器需导出对象（推荐 `module.exports = { ... }`，也兼容 `exports.default` 或脚本末尾 `return { ... }`）：

```js
module.exports = {
  /** 可选：在 urlPatterns 命中后进一步探测页面特征（如 meta / DOM / JSON 标记） */
  async match(url, ctx) {
    return true
  },

  /** 必填：解析漫画作品元数据与章节列表 */
  async fetchSeries(url, ctx) {
    return {
      remoteId: 'series-123',
      title: '作品标题',
      author: '作者',
      description: '简介',
      coverUrl: 'https://example.com/cover.jpg',
      headers: { Referer: 'https://example.com/' }, // 可选：随远程页面抓取携带的白名单头
      chapters: [
        // 懒加载章节（推荐：导入快、首屏仅拉目录）
        {
          remoteId: 'ch-1',
          title: '第 1 话',
          sourceUrl: 'https://example.com/comic/123/ch-1',
          remoteUrl: 'https://example.com/comic/123/ch-1',
          pageCount: 24 // 可选预估页数
        }
        // 或预加载章节（直接内联 pages 数组）
        // {
        //   remoteId: 'ch-2',
        //   title: '第 2 话',
        //   pages: [{ url: 'https://cdn.example.com/ch2/001.jpg', width: 800, height: 1200 }]
        // }
      ]
    }
  },

  /** 必填：按章节拉取图片列表（懒加载章节在阅读器切到该话或批量缓存时触发） */
  async fetchChapterPages(chapter, seriesUrl, ctx) {
    return [
      {
        url: 'https://cdn.example.com/ch1/001.jpg',
        name: '001.jpg',          // 可选
        mime: 'image/jpeg',       // 可选
        width: 800,               // 可选
        height: 1200,             // 可选
        headers: { Referer: seriesUrl }, // 可选（仅白名单头生效）
        cacheKey: 'ch1-001'       // 可选缓存键
      }
    ]
  }
}
```

### 3.2 注入的 `ctx`（`PluginControlledContext`）方法

| 方法 | 说明 |
| --- | --- |
| `ctx.fetchText(url, init?)` | 发起安全 `GET` 请求并返回 `{ status, url, headers, text, notModified? }`；自动合并 `profile.headers` 与 `init?.headers`，支持 `{ etag }` 条件请求；遇到 401/403 自动抛 `ERR_AUTH_REQUIRED`，遇到反爬挑战自动抛 `ERR_CHALLENGE_REQUIRED` |
| `ctx.fetchJson(url, init?)` | 在 `fetchText` 基础上解析 JSON，返回 `{ status, url, headers, data, notModified? }` |
| `ctx.renderPage?(req)` | 可选存在的无头渲染能力；`req = { url, scopeOrigin, scopePrefix?, readySelector?, expandSelector?, settleMs? }`，返回 `{ html, finalUrl }`。`url` 与 `scopeOrigin` 必须同源且为合法 HTTP/HTTPS |
| `ctx.parseHtml(html)` | 解析 HTML 字符串为只读 DOM `Document`（支持 `querySelector` / `querySelectorAll`） |
| `ctx.parseXml(xml)` | 解析 Atom / RSS / OPDS XML 字符串为 `Document` |
| `ctx.getAuth()` | 读取当前图源配置字段（见下方双端安全差异说明） |
| `ctx.resolveUrl(baseUrl, ref)` | 基于 `baseUrl` 安全解析相对链接（仅放行无嵌入凭据的 `http:`/`https:` URL，失败返回 `null`） |
| `ctx.encodeBase64(text)` | 纯 JS UTF-8 Base64 编码（无 Node `Buffer` / 浏览器 `btoa` 依赖） |
| `ctx.detectChallenge(status, headers, bodyText)` | 检测 Cloudflare / hCaptcha / reCAPTCHA 挑战，命中则返回 `ComicSourceError('ERR_CHALLENGE_REQUIRED', ...)`，否则返回 `null` |

---

## 4. 安全规则与平台限制

1. **禁止捆绑第三方爬虫与破解/绕过验证码**
   - 官方核心代码仓库严禁内置第三方漫画站解析器。
   - 插件**不得**尝试绕过 Cloudflare Turnstile、hCaptcha 或 reCAPTCHA。若站点返回人机验证页面，应直接让 `ctx.fetchText` 自动抛出或手动 `throw ctx.detectChallenge(status, headers, body)`（`ERR_CHALLENGE_REQUIRED`），提示用户在浏览器完成验证。
2. **SSRF 与跨源凭据剥离**
   - 所有 URL 仅允许 `http:` / `https:`，禁止 `file:`、`javascript:`、`data:` 与 `user:pass@host` 嵌入凭据。
   - 宿主 HTTP 客户端在每一跳重定向均重新校验目标 IP 安全性；**一旦重定向跨源（`origin` 变化），自动剥离 `Authorization`、`Cookie`、`X-API-Key` 与 `If-None-Match`**。
   - 宿主仅放行 6 个白名单请求头：`Referer`、`User-Agent`、`Accept`、`Authorization`、`Cookie`、`X-API-Key`；其余自定义头一律丢弃。
   - 图片抓取与离线缓存时，仅当图片地址与漫画 `sourceUrl` 同源时才注入已保存的图源凭据。
3. **双端认证存储与读取差异（重要）**
   - 桌面端使用 Electron `safeStorage` 加密存储凭据；Android 端使用 `AndroidKeyStore`（AES-256-GCM，`ks:` 前缀）加密存储。
   - 前端 UI 只能通过 `getComicSourceAuthMeta(sourceId)` 获取已配置的字段名列表（`configuredKeys`），**永远无法读取明文密钥**。
   - **桌面端**适配期内可通过 `ctx.getAuth()` 读取已配置的字段；**Android 端**为保证密钥绝不进入 WebView JS 层，`ctx.getAuth()` 固定返回 `{}`，改由原生 `comic:fetch-http` 在同源请求时自动注入标准认证头：
     - `authorization` → `Authorization: <value>`
     - `apiKey` / `token` → `Authorization: Bearer <value>`（若已带 `Bearer`/`Basic`/`ApiKey` 前缀则保留）
     - `username` + `password` → `Authorization: Basic <base64>`
     - `cookie` → `Cookie: <value>`
     - `xApiKey` → `X-API-Key: <value>`
     - `headerName` + `headerValue` → `<headerName>: <headerValue>`（旧版已保存配置的向后兼容回退）
   - 因此，若希望插件同时兼容 Android 端，请优先使用上述标准 `authFields.key` 命名，避免依赖 JS 手动拼接自定义私密头。
4. **资源与媒体硬性上限**
   - 单页图片 `<= 30 MB`，且宿主必须校验真实图片魔数，仅允许 **JPEG / PNG / WebP / GIF / AVIF / BMP**（严格拒绝 `image/svg+xml`、HTML 或伪造扩展名）。
   - 单部漫画总页数 `<= 5000` 页。
   - 单部漫画本地缓存与归档总体积 `<= 2 GB`。

---

## 5. 完整可运行示例插件

下面给出一个可直接打包安装测试的最小完整插件（支持章节懒加载、相对路径解析与挑战透传）：

### `manifest.json`

```json
{
  "id": "community.demo-manga",
  "name": "示例漫画图源插件",
  "version": "1.0.0",
  "description": "演示 MoonBeam comics:source 沙盒图源插件规范",
  "author": "MoonBeam Community",
  "main": "main.js",
  "permissions": ["comics:source"],
  "comicSources": ["sources/example.json"],
  "platforms": ["windows", "macos", "linux", "android"]
}
```

### `main.js`

```js
module.exports = {}
```

### `sources/example.json`

```json
{
  "id": "example.manga-site",
  "name": "示例漫画站",
  "urlPatterns": [
    "^https://comics\\.example\\.com/series/[a-zA-Z0-9_-]+"
  ],
  "adapter": "sources/example-adapter.js",
  "defaultDirection": "rtl",
  "rateLimitMs": 300,
  "headers": {
    "Referer": "https://comics.example.com/",
    "Accept": "text/html,application/json;q=0.9,*/*;q=0.8"
  },
  "authFields": [
    {
      "key": "cookie",
      "label": "会话 Cookie（可选）",
      "type": "password",
      "secret": true,
      "placeholder": "session=..."
    }
  ]
}
```

### `sources/example-adapter.js`

```js
"use strict";

module.exports = {
  async match(url, ctx) {
    const res = await ctx.fetchText(url);
    const doc = ctx.parseHtml(res.text);
    return Boolean(doc.querySelector('[data-comic-series]'));
  },

  async fetchSeries(url, ctx) {
    const res = await ctx.fetchText(url);
    const doc = ctx.parseHtml(res.text);

    const titleEl = doc.querySelector('h1.series-title');
    const title = titleEl ? titleEl.textContent.trim() : '未命名漫画';
    const authorEl = doc.querySelector('.series-author');
    const descEl = doc.querySelector('.series-summary');
    const coverEl = doc.querySelector('img.series-cover');
    const coverHref = coverEl ? coverEl.getAttribute('src') : null;
    const coverUrl = coverHref ? ctx.resolveUrl(res.url, coverHref) : undefined;

    const chapterNodes = doc.querySelectorAll('.chapter-list a[href]');
    const chapters = Array.from(chapterNodes)
      .map((node, index) => {
        const href = node.getAttribute('href') || '';
        const resolved = ctx.resolveUrl(res.url, href);
        if (!resolved) return null;
        const remoteId = node.getAttribute('data-chapter-id') || `ch-${index + 1}`;
        return {
          remoteId,
          title: node.textContent.trim() || `第 ${index + 1} 话`,
          sourceUrl: resolved,
          remoteUrl: resolved
        };
      })
      .filter(Boolean);

    return {
      remoteId: doc.querySelector('[data-comic-series]')?.getAttribute('data-comic-series') || undefined,
      title,
      author: authorEl ? authorEl.textContent.trim() : undefined,
      description: descEl ? descEl.textContent.trim() : undefined,
      coverUrl: coverUrl || undefined,
      headers: { Referer: res.url },
      chapters
    };
  },

  async fetchChapterPages(chapter, seriesUrl, ctx) {
    const targetUrl = chapter.sourceUrl || chapter.remoteUrl;
    const res = await ctx.fetchText(targetUrl, {
      headers: { Referer: seriesUrl }
    });
    const doc = ctx.parseHtml(res.text);

    const imgs = doc.querySelectorAll('.reader-pages img[data-src], .reader-pages img[src]');
    return Array.from(imgs)
      .map((img, idx) => {
        const raw = img.getAttribute('data-src') || img.getAttribute('src') || '';
        const absUrl = ctx.resolveUrl(res.url, raw);
        if (!absUrl) return null;
        return {
          url: absUrl,
          name: `${String(idx + 1).padStart(4, '0')}.jpg`,
          headers: { Referer: res.url }
        };
      })
      .filter(Boolean);
  }
};
```

> **开发测试提示：** 可在桌面端 **插件中心 → 本地导入目录 / ZIP** 直接加载上述插件，或使用 MoonBeam 内置的协议图源快速测试阅读器全链路。

---

## 6. 内置协议图源快速上手（免编写插件）

### 6.1 `builtin:comic-feed`（MoonBeam Comic Feed JSON）

适合个人静态站点或自建脚本导出标准 `.json` 清单，支持**预加载**与**章节懒加载（`pagesUrl`）**：

```json
{
  "moonbeamComicFeed": 1,
  "remoteId": "demo-001",
  "title": "自建静态漫画示例",
  "author": "Author",
  "coverUrl": "covers/cover.jpg",
  "chapters": [
    {
      "remoteId": "ch-1",
      "title": "第 1 话（预加载）",
      "pages": [
        { "url": "ch1/001.jpg", "width": 800, "height": 1200 },
        "ch1/002.png"
      ]
    },
    {
      "remoteId": "ch-2",
      "title": "第 2 话（懒加载）",
      "pagesUrl": "chapters/ch2.json",
      "pageCount": 18
    }
  ]
}
```

其中懒加载目标 `chapters/ch2.json` 返回 `{ "pages": ["../imgs/001.webp", ...] }`（或直接返回数组）即可。清单还可选声明 `"defaultDirection": "rtl" | "ltr"` 与 `"defaultMode": "strip" | "single" | "double"`，作为首次阅读的默认翻页方向与版式。若服务需要鉴权，可在导入弹窗的 **图源认证设置** 中为 `builtin:comic-feed` 配置 `apiKey`（Bearer Token）、`xApiKey`（`X-API-Key` 请求头）、`username` / `password`（Basic Auth）或 `cookie`。服务返回 `ETag` 时，后续同步会携带 `If-None-Match`，未变化则返回 `304`，宿主保持目录与缓存不变。

### 6.2 `builtin:opds-pse`（Komga / Kavita / Lanraragi）

原生支持带 **OPDS Page Streaming Extension (`opds-pse`)** 的 Atom XML 系列订阅源（链接包含 `/opds` 或 `.xml` / `.atom` / `.opds`）：
1. 在「导入在线漫画」弹窗点击 **图源认证设置**，选择 `OPDS 1.2 + Page Streaming`，填入自建书库的 `username` / `password`、`apiKey`，或 Komga 等支持的 `xApiKey`（`X-API-Key` 请求头）。
2. 复制 Komga / Kavita 某部作品系列的 OPDS 1.2 链接（形如 `http://192.168.x.x:25600/opds/v1.2/series/42`）粘贴导入。
3. 宿主会自动识别 `<link rel="http://vaemendis.net/opds-pse/stream" href=".../pages/{pageNumber}" pse:count="N" />` 并展开全话分页，同时把该局域网源（`explicitLanOrigin`）加入当前导入的安全白名单，支持边看边缓存与整话离线下载。
