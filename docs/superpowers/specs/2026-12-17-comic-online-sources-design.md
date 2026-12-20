# MoonBeam 跨端漫画阅读器设计规格（阶段 2：在线漫画站与插件图源体系）

> **日期**：2026-12-17  
> **目标分支**：`feat/comic`（已合并最新 `dev` v1.0.9 基线 `367857c`）  
> **覆盖平台**：桌面端（Windows / macOS / Linux）与 Android 客户端同步支持

---

## 1. 背景与定位

阶段 1 已在桌面端与 Android 端落地本地 `.cbz` / `.zip` 与本地图片文件夹阅读体验，并确立了统一的 `documents (format = 'comic')` + `files/<docId>-assets/comic.json`（`v: 1`）三层数据模型（作品 → 章节 → 页面）。

阶段 2 在不破坏任何阶段 1 本地漫画逻辑的前提下，引入**在线漫画站 URL 导入、开放标准协议支持、社区 `comics:source` 插件扩展、章节按需懒解析、Read-Through 边读边缓存、多话追更同步与离线缓存管理**。

### 1.1 核心策略
- **定位（对标 DocSite）**：用户在书架输入作品详情页 URL，自动或手动匹配已启用的 `comics:source` 图源插件或内置开放标准适配器；秒级导入作品元数据与章节目录；阅读或下载某话时按需解析该话图片页表，页面图片通过 `moonbeam-asset://files/comic/<docId>/<pageNum>` 透明走 Read-Through 缓存。
- **合规与插件边界**：
  - 主仓库**不包含任何第三方盗版漫画站爬虫**。
  - 主仓库内置两套开放标准协议（`builtin:comic-feed` 标准 JSON 清单与 `builtin:opds-pse` Komga / Kavita / Lanraragi 协议），并提供社区插件示例与编写文档。
  - 第三方漫画站全部由社区插件通过 `'comics:source'` 权限 + `manifest.comicSources` 扩展。
- **防盗链、SPA 渲染与鉴权边界**：
  - 复用桌面端 `siteConnection.ts` + `siteBrowser.ts` 与 Android 端 `SiteHttpClient.kt` + `SiteRenderHost.kt` 的 SSRF 守卫、私有 IP 校验（仅显式导入局域网源时放行目标来源）与隐藏无头渲染沙箱。
  - 支持白名单请求头（`Referer` / `User-Agent` / `Accept` / `Authorization` / `Cookie` / `X-API-Key`），**跨源重定向时强制剥离 `Authorization`、`Cookie` 与 `X-API-Key`**。
  - 支持插件声明的 `authFields`（如 API Key、Basic Auth、Cookie），分别经由 Electron `safeStorage` 与 Android Keystore AES-GCM 加密存储，明文凭据永不回传渲染进程。
  - 遇到 Cloudflare Turnstile / hCaptcha / reCAPTCHA 等人机验证时直接返回 `ERR_CHALLENGE_REQUIRED` 明确提示，绝不尝试破解或绕过。

---

## 2. 插件与图源契约（`comics:source`）

### 2.1 权限与 Manifest 声明
- `PluginPermission`（[plugins.ts](file:///home/ma/codes/MoonBeam/src/shared/plugins.ts) 与 `PluginStore.kt`）新增 `'comics:source'`。
- `PluginManifest` 新增 `comicSources?: string[]`（最多 16 个安全相对 `.json` 路径，安装校验规则与 `siteProfiles` 对齐）。
- 图源画像 JSON 结构：
  ```ts
  export interface ComicSourceAuthField {
    key: string
    label: string
    placeholder?: string
    secret?: boolean
  }

  export interface ComicSourceProfile {
    id: string
    name?: string
    urlPatterns: string[]
    adapter: string
    adapterCode?: string
    authFields?: ComicSourceAuthField[]
    defaultDirection?: 'rtl' | 'ltr'
    rateLimitMs?: number
    headers?: Record<string, string>
  }
  ```

- `rateLimitMs` 由宿主按图源限速（桌面 `ComicRemoteService` 与 Android `androidComicService` 的页面抓取、章节请求与离线缓存均生效，上限 60 秒）；`defaultDirection` 与系列级 `defaultMode` 仅作为首次阅读的默认值，用户已保存的阅读偏好始终优先。
- SPA 渲染不再使用声明式 `browser` 配置块，改由适配器在需要时调用 `ctx.renderPage(...)`。

### 2.2 沙箱适配器接口（`adapter.js`）
图源适配器以严格受限函数体在跨端运行时内运行（禁用 Node 全局对象、屏蔽网络直接访问），通过宿主注入 `ctx` 完成网络与解析操作：
- `match(url, ctx): boolean | Promise<boolean>`
- `fetchSeries(url, ctx): Promise<ComicSeriesPayload>`（返回标题、作者、简介、封面、默认排版/阅读方向及有序章节列表 `chapters[]`）
- `fetchChapterPages(chapter, series, ctx): Promise<ComicRemotePageInput[]>`（当章节未内联页面时，按需返回有序页面 URL 与可选单页请求头/尺寸）

---

## 3. 数据模型演进（向后兼容 `comic.json` `v: 1`）

复用 `COMIC_ARCHIVE_VERSION = 1` 与 `sourceKind: 'site'`，仅向后兼容地扩展可选字段：
- `ComicChapter`：新增 `remoteId?`、`sourceUrl?`、`updatedAt?`、`pagesLoaded?: boolean`（缺省等价 `true`）、`cachedCount?: number`。
- `ComicPageLocator`（`remote` 分支）：
  ```ts
  {
    kind: 'remote'
    url: string
    headers?: Record<string, string>
    cachedFile?: string
    mime?: string
    byteSize?: number
  }
  ```
- `ComicManifest.sourceMeta`：扩展 `author?`、`description?`、`coverUrl?`、`newChapterCount?`、`etag?`、`headers?`。
- `DocumentAnchor`（`kind: 'comic'`）：新增可选 `chapterId?: string`。

### 3.1 追更防漂移与懒展开重映射（`manifestMerge.ts`）
- **稳定章节 ID**：追更同步时按 `remoteId → sourceUrl → normalized title` 匹配已有章节并保留原 `chapter.id`。
- **前序章节懒展开重映射**：当某章由 `pagesLoaded: false`（默认占位 `0` 页或尚未分配页）展开为真实页面列表，导致后续章节全书 1-based `index` 后移时，`applyChapterPagesToManifest` 重算全局 `index` / `startPage` 并生成 `pageRemap: Record<number, number>`，宿主在同一数据库事务中同步更新对应 `documents` 与 `notes.anchor_json` 页码，确保旧批注与阅读进度不错位。
- **全局安全上限复用**：严格遵守总页数 `<= 5000`、单页字节 `<= 30MB`、单本累计 `<= 2GB` 与 7 种白名单图片格式校验。

---

## 4. Read-Through 缓存、章节阅读与 UI 交互

- **资产路由与缓存落盘**：
  - `moonbeam-asset://files/comic/<docId>/<pageNum>` 识别 `locator.kind === 'remote'`：若 `files/<docId>-assets/remote/<sha256>.<ext>` 已存在直接流式返回并附带 `'Access-Control-Allow-Origin': '*'`；否则按单页键 `docId:pageNum` 做 `inflight` 去重抓取、检验图片真实魔数与 30MB 上限，原子 rename 落盘后更新 `comic.json` 中的 `cachedFile`。
- **阅读器懒加载**：
  - 桌面端 `ComicReader` 与移动端 `MobileComicReader` 对 `pagesLoaded === false` 的章节在点击目录跳转或跨话翻页时自动调用 `ensureComicChapterPages(docId, chapter.id)`，展示加载状态后直接切入该话首页。
- **同步与离线缓存管理器**：
  - 提供独立弹窗/底部面板查看图源地址、上次同步时间、`立即同步目录`（汇报新增章节数）、逐章勾选缓存 / 一键缓存全本（有限并发 `3`、节流进度广播 `onComicCacheProgress`、支持随手取消）与`清理离线缓存（保留目录与笔记）`。
- **书架与凭据配置**：
  - 桌面端与移动端书架新增`导入漫画网址…`，内置图源选择（自动匹配 / 指定源）与内联折叠`配置图源凭据`表单，方便输入私有库账号/API Key/Cookie 后立即导入。
