# MoonBeam 跨端漫画阅读器设计规格（阶段 1）

> **日期**：2026-12-17  
> **目标分支**：`feat/comic`（基于 `dev`）  
> **覆盖平台**：桌面端（Windows / macOS / Linux）与 Android 客户端同步支持

---

## 1. 背景与范围定位

### 1.1 问题背景
MoonBeam 目前支持 PDF、Markdown、DOCX、TXT 与 EPUB 五种本地文本/版式文档以及在线文档站，但对原生漫画场景存在明显短板：
1. 无法直接导入 `.cbz` / `.zip` 漫画压缩包与本地漫画图片文件夹。
2. 现有 `PdfReader` 以 Canvas 栅格化渲染，内存开销高，且缺少日漫 **RTL（从右到左）翻页**、**智能双页跨页拼接**与**条漫无边距无缝长图**排版；`FlowReader` 则面向富文本段落虚拟化，不适合直接承载漫画视图交互。
3. 看生肉漫画时的高清框选识图/台词翻译与按页批注锚定尚未针对漫画建立独立载体与提示词适配。

### 1.2 分阶段范围与明确边界
借鉴 MoonBeam DocSite（文档站）的演进经验，漫画能力拆为两个独立子项目分阶段落地：
- **阶段 1（本规格覆盖范围）：本地漫画核心与跨端阅读器**
  - 支持 `.cbz` / `.zip` 漫画包与本地图片文件夹导入（桌面端与 Android 同步支持）。
  - 提供独立 `comic` 文档格式、按页按需资产读取、桌面端 `ComicReader` 与移动端 `MobileComicReader`、统一条漫/单页/双页排版内核。
  - 原位接入 MoonBeam 现有的 **框选识图 / 生肉翻译**、**按页归一化坐标锚定带图笔记**、**统一书架封面/分组/进度与阅读日历**。
- **阶段 2（后续独立规格，不在本次实现内，但本规格预留前向模型）：漫画站在线导入与追更体系**
  - 参考 `SiteProfile` 插件机制扩展声明式/脚本式漫画图源接口，实现 URL 导入漫画、章节目录同步、懒加载图片缓存与离线章节下载。

### 1.3 明确非目标（阶段 1 Out of Scope）
- 不支持 `.cbr`（RAR 专有格式）与加密压缩包原生解包，遇到此类文件直接给出清晰中文错误提示并中止导入。
- 不对漫画图片执行全本后台 OCR 或 FTS5 全文台词索引。
- 不在主仓库内硬编码第三方盗版漫画站点爬虫。

---

## 2. 数据模型与前向兼容架构

### 2.1 SQLite `documents` 与 `document_covers` 复用
扩展共享类型 `DocFormat`（`src/shared/types.ts`）为：
```ts
export type DocFormat = 'pdf' | 'md' | 'docx' | 'txt' | 'epub' | 'html' | 'comic'
```
`comic` 格式直接写入桌面端与 Android 端的 SQLite `documents` 与 `document_covers` 表，无需修改核心数据库表结构：
- `format = 'comic'`
- `file_path`：`.cbz`/`.zip` 归档时指向 `files/<docId>.cbz`；文件夹归档时指向 `files/<docId>-assets/comic.json`
- `last_pdf_page`：复用存储当前 1-based 页码（默认 `1`）
- `last_scroll_pos`：复用存储条漫（`strip`）模式或缩放后的垂直滚动偏移 `scrollTop`
- `reading_percent`：按 `(currentPage / totalPages)`（双页模式下取跨页最远页码）计算的 `0–100` 百分比
- `document_covers`：导入时从第 1 页图像生成缩略 PNG 封面

### 2.2 统一漫画索引清单 `files/<docId>-assets/comic.json`（`v: 1`）
从阶段 1 起严格按 **作品（Comic）→ 章节/话（Chapter）→ 页面（Page）** 三层结构建模，确保阶段 2 接入漫画站分话懒加载时阅读器、书架与笔记零重构：

```ts
export const COMIC_ARCHIVE_VERSION = 1

export type ComicSourceKind = 'cbz' | 'folder' | 'site'

export type ComicPageLocator =
  | {
      kind: 'zip'
      entryName: string
      localOffset: number
      compressedSize: number
      uncompressedSize: number
      method: 0 | 8
    }
  | {
      kind: 'file'
      relPath: string // 相对于 files/<docId>-assets/ 的路径，例如 pages/0001.jpg
    }
  | {
      kind: 'remote' // 阶段 2 漫画站预留
      url: string
      cacheKey?: string
    }

export interface ComicChapter {
  id: string
  index: number        // 0-based
  title: string
  startPage: number    // 1-based 起始页码
  pageCount: number
  remoteUrl?: string   // 阶段 2 预留
  cached?: boolean     // 阶段 2 预留
}

export interface ComicPage {
  index: number        // 1-based 全局页码
  chapterId: string
  name: string         // 展示用文件名（不含路径）
  mime: string         // image/jpeg | image/png | image/webp | image/gif | image/avif | image/bmp
  width?: number       // 懒回填或导入探测后的原始像素宽
  height?: number      // 懒回填或导入探测后的原始像素高
  locator: ComicPageLocator
}

export interface ComicManifest {
  v: 1
  sourceKind: ComicSourceKind
  chapters: ComicChapter[]
  pages: ComicPage[]
  sourceMeta?: {       // 阶段 2 漫画站预留
    sourceUrl: string
    sourcePluginId: string
    remoteId?: string
    lastSyncedAt?: number
  }
}
```

章节提取规则：
- 单层压缩包/目录（图片直接位于根层或统一包内单层目录 `BookName/*.jpg` 下）生成 1 个隐式默认章节，UI 仅在 `chapters.length > 1` 时在左侧目录栏展示章节跳转列表。
- 多子目录结构（如 `Vol.1/01.jpg`、`第2话/01.png`）按自然排序为每组子目录生成独立 `ComicChapter`，保持 `startPage` 与连续全局 `pages` 映射一致。

### 2.3 `DocumentAnchor` 与单本阅读偏好模型
1. **笔记锚点扩展**（`src/shared/types.ts`）：
   ```ts
   export type DocumentAnchor =
     | { kind: 'flow'; ... }
     | { kind: 'pdf'; ... }
     | {
         kind: 'comic'
         pageNumber: number
         rects: Array<{ x: number; y: number; w: number; h: number }>
         quote?: string
         imagePath?: string
       }
   ```
   `rects` 采用 `[0, 1]` 相对原图宽高的归一化坐标，在条漫、单页、双页与任意缩放比例下均保持精确贴合。

2. **单本漫画阅读偏好**（`ComicViewPrefs`）：
   ```ts
   export type ComicLayoutMode = 'strip' | 'single' | 'double'
   export type ComicReadDirection = 'rtl' | 'ltr'
   export type ComicFitMode = 'contain' | 'width'

   export interface ComicViewPrefs {
     mode: ComicLayoutMode
     direction: ComicReadDirection
     singleCover: boolean
     fitMode: ComicFitMode
   }
   ```
   - 持久化存储于 `localStorage` 键 `moonbeam:comic-prefs:v1`（按 `docId` 映射存储）。
   - 首次打开（无已存偏好）时，通过前 3 页已加载尺寸调用 `inferDefaultComicPrefs` 自动推导默认值：
     - 若样本平均高宽比 `height / width >= 2.2`，默认 `{ mode: 'strip', direction: 'ltr', singleCover: true, fitMode: 'width' }`；
     - 否则默认 `{ mode: 'single', direction: 'rtl', singleCover: true, fitMode: 'contain' }`。

---

## 3. 导入归档与按页资产直出（桌面端 + Android）

### 3.1 支持格式与自然排序规则
- **图片白名单扩展名**：`.jpg`、`.jpeg`、`.png`、`.webp`、`.gif`、`.avif`、`.bmp`。
- **路径清洗与安全过滤**：
  - 过滤 `__MACOSX/`、`.DS_Store`、`Thumbs.db`、`.` 开头的隐藏文件/目录与非图片文件。
  - 拦截含 `..`、前导 `/` 或 `\`、Windows 盘符（`^[a-zA-Z]:`）的恶意路径。
- **共享自然排序**（`src/shared/comicSort.ts`，Android 端在 `ComicArchive.kt` 实现等价自然比较）：
  - 将路径拆分为目录与文件名段，每段按连续数字块拆词比较数值大小（例如 `2.jpg < 10.jpg`、`第2话 < 第10话`、`ch01_p2.png < ch01_p10.png`），非数字段按大小写折叠的 `localeCompare` 比较。

### 3.2 `.cbz` / `.zip` 漫画包（流式归档 + 按偏移单页直出）
为了避免 300MB+ 大体积漫画包在导入时双倍占用磁盘或阻塞 UI，`.cbz` / `.zip` 不做全量解压落盘：
- **桌面端（`src/main/comicArchive.ts`）**：
  1. 流式读取并校验文件头魔数（必须为 ZIP，拒绝改后缀的 RAR/7z）并计算流式 SHA-256 `fileHash` 查重。
  2. 流式复制至 `files/<docId>.cbz`。
  3. 仅读取文件尾部（最多 64 KB）定位 EOCD，扫描中央目录条目：
     - 若检测到通用位标志 bit 0（加密压缩包），直接报错中止并清理已复制文件。
     - 若未置位 bit 11（UTF-8 文件名标志），复用 `src/shared/textEncoding.ts` 对原始字节名做 UTF-8 / GB18030 / Shift-JIS 解码，避免中文或日文漫画名/话数乱码。
     - 限制总页数上限 `5000`、单页解压大小上限 `30 MB`、总声明解压上限 `2 GB`。
  4. 按自然序生成 `ComicManifest`（每个条目记录 `localOffset`、`compressedSize`、`uncompressedSize`、`method`），仅单独解压第 1 页用于生成书架封面 PNG，将清单写入 `files/<docId>-assets/comic.json`。
- **Android 端（`android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt`）**：
  1. 通过 `ActivityResultContracts.OpenDocument()` 允许选择 `.cbz` / `.zip`（匹配 MIME `application/vnd.comicbook+zip`、`application/x-cbz`、`application/zip` 及扩展名兜底）。
  2. 流式复制到 `files/<docId>.cbz` 并同步计算 SHA-256 去重。
  3. 使用 Android 原生 `ZipFile` 扫描全部条目，校验图片扩展名与大小安全阈值，按自然序构建 `comic.json`，仅提取第 1 张图生成封面 PNG。

### 3.3 本地图片文件夹导入
- **桌面端**：
  1. 文件选择器新增「导入漫画文件夹」按钮（IPC `doc:import-comic-folder`，使用 `dialog.showOpenDialog({ properties: ['openDirectory', 'multiSelections'] })`）。
  2. `importLocalFiles` 对拖拽/传入目录增加智能识别：若目录内包含有效漫画图片（直接位于根层，或各子目录均包含图片）且不包含 `.pdf/.md/.markdown/.docx/.txt/.epub` 文档文件，则按单本 `'comic'` 归档；若含传统文档则保留现有递归导入多份文档的行为，不破坏原有拖文件夹导入文档体验。
  3. 归档时将自然序图片复制至 `files/<docId>-assets/pages/<序号>.<ext>`，生成 `comic.json`（`sourceKind: 'folder'`，`locator.kind = 'file'`）；目录 `fileHash` 基于「自然序相对路径 + 字节长度 + 第 1 页/末页首尾 4KB 采样」计算 SHA-256，防止同本目录重复导入。
- **Android 端**：
  1. 新增 `ActivityResultContracts.OpenDocumentTree()` 入口（「导入漫画文件夹」），调用桥接 `pickComicFolder`。
  2. 通过 `DocumentFile.fromTreeUri` 遍历根目录及一层子目录收集图片，流式复制到应用私有存储 `files/<docId>-assets/pages/` 并生成 `comic.json` 与封面，导入完成后不依赖 SAF 持久化 URI 权限。

### 3.4 统一 `moonbeam-asset://` 按页直出协议
双端复用同一套图片请求地址：
```
moonbeam-asset://files/comic/<docId>/<pageIndex>
```
- **桌面端（`src/main/index.ts` `protocol.handle('moonbeam-asset', ...)`）**：
  - 在虚拟路径分支中（位于通用磁盘直读校验之前）识别 `^files\/comic\/([^/]+)\/(\d+)$`，校验 `<docId>` 不含路径穿越字符后，查找/加载并缓存在内存 LRU（例如最近 8 本）的 `comic.json` 解析结构。
  - 若 `locator.kind === 'zip'`：按 `localOffset` 从 `files/<docId>.cbz` 精确读取局部变量头长度后读取 `compressedSize` 字节，Stored（`method === 0`）直接返回，Deflate（`method === 8`）经 `zlib.inflateRaw` 解压后返回 `Response(bytes, { headers: { 'Content-Type': page.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } })`。
  - 若 `locator.kind === 'file'`：校验绝对路径严格位于 `files/<docId>-assets/pages/` 之下后直接 `net.fetch(pathToFileURL(abs).toString())` 返回。
- **Android 端（`MainActivity.kt` `shouldInterceptRequest`）**：
  - 匹配相同路径后调用 `serveComicPage(docId, pageIndex)`：
    - ZIP 来源：从 `ZipFile` 按 `entryName` 获取 `InputStream`（使用轻量 `ZipFile` LRU 缓存池，上限 4 个打开句柄并在 `onDestroy`/低内存时关闭），返回 `WebResourceResponse(mime, null, 200, "OK", immutableHeaders, inputStream)`。
    - 文件来源：安全校验路径后返回 `FileInputStream`。
- **索引自愈与清理**：
  - 若 `comic.json` 缺失或 `v !== COMIC_ARCHIVE_VERSION` 且 `files/<docId>.cbz` 存在，打开文档时自动从归档重建 `comic.json`。
  - 删除 `'comic'` 文档时同步删除 `files/<docId>.cbz` 与 `files/<docId>-assets/`，确保磁盘零残留。

---

## 4. 共享漫画排版引擎与跨端阅读器

### 4.1 共享排版计算核心（`src/shared/comicLayout.ts`）
纯函数模块，无 DOM/Node 依赖，由桌面端、移动端及单元测试共同导入使用：
- `detectWideSpread(width?: number, height?: number): boolean`：当 `width && height && width / height > 1.15` 时返回 `true`，标识横向跨页图。
- `inferDefaultComicPrefs(dimensions: Array<{ width?: number; height?: number }>): ComicViewPrefs`：取前 3 个有效尺寸计算平均高宽比，判定初始 `'strip'` vs `'single'`。
- `buildComicSpreads(pages: ComicPage[], prefs: Pick<ComicViewPrefs, 'mode' | 'direction' | 'singleCover'>): ComicSpread[]`：
  - 返回 `ComicSpread` 数组：`{ id: string; spreadIndex: number; pageNumbers: number[]; displayPages: ComicPage[] }`。
  - `'strip'` / `'single'`：每页独立成一个 unit。
  - `'double'`：若 `singleCover === true` 且为第 1 页则独占一屏；任意页为横向跨页图（`detectWideSpread`）则独占一屏（若上一页尚未配对则先独立成屏，保证跨页不错位）；其余按连续两页配对，`direction === 'rtl'` 时 `displayPages` 按视觉从左到右排列为 `[secondPage, firstPage]`，使右侧显示先读页、左侧显示后读页。
- `stepComicSpread(currentPage: number, visualDirection: 'left' | 'right' | 'next' | 'prev', spreads: ComicSpread[], readDirection: ComicReadDirection): number`：
  - `'left'` 在 `rtl` 下对应前进（`+1` 屏），在 `ltr` 下对应后退（`-1` 屏）；`'right'` 相反；`'next'`/`'prev'`（如 `Space` / 滚轮 / 章节跳转）始终按阅读逻辑前后推进。

### 4.2 桌面端阅读器（`src/renderer/src/components/ComicReader.tsx` + `src/renderer/src/styles/comic.css`）
1. **三种排版视图**：
   - **`strip`（条漫无缝长图）**：容器设 `gap: 0; padding: 0`，图片居中按阅读宽度或容器宽度铺满。开启**视口虚拟化窗口**（仅挂载当前可见页及前后各 4 页 `<img>`，窗口外元素以已知 `width / height` 或默认宽高比计算固定像素高度占位），同步应用已验证过的上滑高度补偿保护（`scrollTop > 2` 时按可见锚点补偿，不引发上滑抽搐）。
   - **`single`（单页）与 `double`（双页跨页）**：居中展示当前 `ComicSpread`，支持 `fitMode: 'contain' | 'width'` 切换，双页无中缝合并对齐。
2. **缩放、平移与操作交互**：
   - `Ctrl / ⌘ + 滚轮` 缩放（50%–300%，复现并适配 [zoomAnchor.ts](file:///home/ma/codes/MoonBeam/src/renderer/src/engine/zoomAnchor.ts) 视口像素锚定），放大超过视口宽度时支持按住左键或 `Space + 拖拽` 平移。
   - **三区点击翻页**：非框选状态下在 `single` / `double` 画布左 30% 点击执行 `'left'` 翻页、右 30% 执行 `'right'` 翻页、中间 40% 轻点切换沉浸全屏 / 唤出顶底控制栏。
   - 键盘快捷键：`←` / `→` 按 `readDirection` 翻页，`PageUp` / `PageDown` / `Space` / `Shift + Space` 按逻辑页前后翻页，全屏态兼容 `Esc` 退出框选/弹层。
   - 底部悬浮页码控制条：显示 `当前页 / 总页数` 与拖动跳转滑块（对标 `PdfReader` 不反抢滑块，防抖 150ms 后加载目标页并静默预加载后续 2–3 页）。
   - **多话目录联动**：当 `manifest.chapters.length > 1` 时，将章节转为层级 `TocItem[]` 交给现有 `LeftDrawer` / `ReaderOutline` 展示，点击直接跳至 `chapter.startPage`。

### 4.3 Android 端阅读器（`src/mobile/components/MobileComicReader.tsx` + `src/mobile/styles/mobile.css`）
- **窄屏自适应**：当视口宽度 `< 720px` 时，`double` 模式自动降级按单页渲染（保存偏好不受影响，横屏或平板 `>= 720px` 时自动恢复双页）。
- **触控与手势**：
  - `single` / `double` 模式支持横向滑动切页、左/右三区轻点翻页、中间轻点显隐顶底沉浸栏；双指捏合平滑缩放与双击 `1x ↔ 2x` 切换，放大状态下禁止横滑误切页，优先响应画面平移。
  - `strip` 模式采用原生惯性垂直滚动 + ±4 页虚拟窗口挂载；底部弹窗滑块使用本地草稿值隔离滚动回写冲突，避免拖动手柄回弹。

---

## 5. AI 框选生肉翻译、按页笔记与书架集成

### 5.1 高清原图框选识图与生肉翻译
- **触发方式**：
  - 桌面端：`Alt + 拖拽`（macOS `⌥ + 拖拽`）直接进入区域框选，或在顶栏点击「框选识别」切换框选模式。
  - Android 端：阅读底部栏提供「框选识图」开关按钮，在当前漫画页手指拖出选区矩形。
- **原图级裁剪管线**：
  - 选区松手后，根据选区在目标 `<img>` 渲染矩形中的相对比例，换算到 `img.naturalWidth × img.naturalHeight` 原始像素区域，在离屏 `<canvas>` 上按原图清晰度裁剪导出（若超长图选区尺寸大于 `2048px`，等比缩放至长边 `2048px` 以内以控制视觉接口载荷与成本）。
  - 调用现有 `window.api.saveCapture(dataUrl)` 落盘并获取 `imagePath`，创建带 `anchor: { kind: 'comic', pageNumber, rects: [normRect] }` 的 `SelectionPayload`，直接打开现有 `SelectionPopover` / `MobileSelectionBar`。
- **漫画生肉翻译提示词增强**：
  - 扩展 `buildVisionTranslateMessages(docTitle, customPrompts, format)`（`src/renderer/src/engine/prompts.ts`）：当 `format === 'comic'` 且用户未覆写全局翻译提示词时，在系统提示中使用漫画专用译法指令（保留台词口吻、按对话框顺序分段译出、补充必要拟声词/文化梗说明，不强制输出公式 LaTeX 提示），仍完整走独立视觉模型路由与 `translationCache`（若命中）。

### 5.2 按页锚定带图笔记（`kind: 'comic'`）
- 在每个已挂载漫画页上方叠放透明 SVG/DIV 锚点层（`pointer-events: none`，框体本身 `pointer-events: auto`），按当前页面匹配的 `kind: 'comic'` 笔记 `rects` 渲染 8 色荧光/虚线框。
- 桌面端点击/悬停笔记框打开 `NoteHoverCard` 编辑批注；移动端点击笔记框直接弹出笔记查看/编辑面板。
- 在右侧笔记栏点击任意漫画笔记，自动切至 `anchor.pageNumber`（`strip` 模式下精确滚至该页对应纵坐标位置并高亮闪烁动画 1.5s）。
- 带图导出 Markdown 兼容 `kind: 'comic'` 锚点标签（例如 `第 X 页 · 漫画批注`），复用现有 `exporter.ts` 截图相对路径处理。

### 5.3 AI 助教与书架/统计集成
- **AI 助教**：漫画文档不做全文切分与后台 OCR，右侧 `RightDrawer` / `MobileReader` 对话区自动隐藏“结合全文 / 智能检索”开关，用户发送带截图问题或结合书名/当前章节名自由提问时正常走 `TutorChat` / `LlmClient` 流式对话与前缀缓存。
- **书架与统计**：
  - `src/renderer/src/engine/formatLabels.ts`、`Bookshelf.tsx`、`BookshelfControls.tsx`、`MobileBookshelf.tsx` 增加 `'comic'`（标签 `COMIC` / `漫画`，加入格式筛选器）。
  - 打开、翻页与关闭同步记录 `markDocumentOpened`、`updateScrollPos` 与 `readingClock` 阅读时长统计。

---

## 6. 边界容错、安全护栏与测试验证

### 6.1 安全与异常处理
- **压缩包安全检查**：严格校验 PKZIP 本地头/中央目录魔数，拦截伪造 `.cbz`（如实际为 RAR/7z，提示“暂不支持 RAR/加密压缩包，请转换为标准 CBZ/ZIP 后导入”）、加密位、目录穿越与畸形超大条目（单页 > 30MB 或总页数 > 5000）。
- **原子导入**：任何阶段校验失败或页面数为 0，立即回滚清理 `files/<docId>.cbz`、`files/<docId>-assets/` 与 SQLite 记录，不在书架留下空文档。
- **坏图兜底与防抖控制**：单张损坏图片渲染轻量占位卡片与“重试加载”按钮，不影响前后翻页；快拖跳页或条漫快速滑动时取消未发出的冗余预加载请求。

### 6.2 跨端端到端与回归测试计划
- 新增 `tests/comic.test.mjs` 并纳入 `package.json` 的 `"test"` 脚本（`node --test tests/smoke.mjs tests/docsite.test.mjs tests/comic.test.mjs`）：
  1. `comicSort` 自然排序、多话章节提取、隐私/系统垃圾目录过滤与路径穿越拦截。
  2. `comicArchive` 端到端测试：构造包含 Stored 与 Deflate 图片及 GBK 编码目录名的测试 `.cbz`，验证 EOCD 解析、SHA-256 去重、单页偏移直读解压、伪造 RAR/加密包拒绝、目录导入归档与删除清理。
  3. `comicLayout` 单元测试：验证条漫/单页/双页配对、横屏跨页图独占整屏、`singleCover` 开关、RTL/LTR 顺序及翻页步进、高宽比自动模式推导。
  4. `prompts.ts` 漫画翻译提示词分流、`comic` 文档锚点与书架接线源码/类型检查。
- 每次改动后运行：`npm run typecheck`、`npm test`（含 `tests/comic.test.mjs`）、`npm run build && npm run build:mobile`（以及 Android Kotlin 编译校验）。
