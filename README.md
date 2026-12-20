<div align="center">

<img src="./resources/icon.png" width="84" alt="MoonBeam 图标" />

<h1>MoonBeam（月光）</h1>

**本地优先、纸张至上的跨端 AI 精读工作空间（桌面端 & Android）。**

简体中文 · [English](./README.en.md)

<p><a href="https://github.com/yelle233/MoonBeam/releases"><img src="https://img.shields.io/github/v/release/yelle233/MoonBeam?color=2f5e4e&amp;style=flat-square" alt="最新版本" /></a> <a href="https://github.com/yelle233/MoonBeam/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/yelle233/MoonBeam/build.yml?branch=main&amp;label=build&amp;style=flat-square" alt="构建状态" /></a> <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-2f5e4e?style=flat-square" alt="支持平台" /> <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square" alt="Electron 35" /> <img src="https://img.shields.io/badge/React-19-20232A?style=flat-square" alt="React 19" /> <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2f5e4e?style=flat-square" alt="MIT 许可证" /></a> <a href="#star-history"><img src="https://img.shields.io/github/stars/yelle233/MoonBeam?color=2f5e4e&amp;style=flat-square" alt="GitHub Stars" /></a></p>

<br />

<img src="./docs/readme/hero-zh-CN.svg" width="100%" alt="MoonBeam 划词精读动图：划选梯度饱和区原位弹出微气泡，点击释流式写出解释，收进笔记保留琥珀高亮，按 Esc 回到干净纸面" />

<br /><br />

<p><a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-windows-zh-CN.svg" height="56" alt="下载 MoonBeam Windows 版：x64 安装程序" /></a>&nbsp;&nbsp;<a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-macos-zh-CN.svg" height="56" alt="下载 MoonBeam macOS 版：Apple 芯片与 Intel" /></a>&nbsp;&nbsp;<a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-linux-zh-CN.svg" height="56" alt="下载 MoonBeam Linux 版：Ubuntu amd64 DEB" /></a>&nbsp;&nbsp;<a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-android-zh-CN.svg" height="56" alt="下载 MoonBeam Android 版：Android 8.0+ APK" /></a></p>

<br />

[官网文档](https://moonbeamapp.app/) · [插件市场](https://github.com/yelle233/MoonBeam-Plugins) · [贡献者](#contributors)

</div>

<br />

**MoonBeam（月光）** 为论文、技术文档、电子书与漫画深度阅读而生——平时只留一张安静纸面，需要时原位划词问答、框选公式识图、锚定批注，用完即隐。

| 纸张优先，文档、漫画与文档站合一 | 原位 AI，用完即隐 | 本地优先，开放扩展 |
| --- | --- | --- |
| 原生支持 **PDF / Markdown / DOCX / TXT / EPUB / CBZ 漫画**，导入 **Sphinx 文档站** 与 **在线漫画**（桌面端与 Android 端），内置 KaTeX、Mermaid 与 Callout。 | 划词原位译/释/记/问，<kbd>Alt</kbd> 拖拽框选识图（文档与漫画对白均可），按 <kbd>Esc</kbd> 退回正文。 | 数据全留本地 SQLite，支持 BYOK 与本机免密模型，Plugin SDK v2 社区插件按需安装。 |

---

<a name="in-place"></a>

## 一划即问

选中任意词句，翻译、解释、记笔记与多轮追问就在段落旁浮现，不必切换窗口：

<p align="center">
  <img src="./docs/screenshots/05-selection-popover.png" width="84%" alt="MoonBeam 原位划词微气泡：翻译、解释、记笔记与追问、流式 KaTeX 解释与 8 色标记工具栏" />
</p>

| `译` / `释` / `记` / `问` | 三角色模型路由 |
| --- | --- |
| 划词原位流式输出 Markdown 与公式，一键收进笔记或继续追问。 | **快速模型**管翻译，**主力模型**管解释与问答，**视觉模型**可独立配置。 |
| **内联多轮追问** | **按 Esc 即隐** |
| 气泡内结合本地索引多轮追问，也可一键移至右侧栏延续长对话。 | 查找栏、划词气泡、笔记卡片与框选模式按 <kbd>Esc</kbd> 依次退场。 |

---

<a name="highlights"></a>

## 精读亮点

### 框选公式与图表识图
<p align="center">
  <img src="./docs/screenshots/10-region-capture.png" width="84%" alt="MoonBeam PDF 框选公式识图截图" />
  <br />
  <sub>按住 <kbd>Alt</kbd>（macOS <kbd>⌥</kbd>）拖拽，在任意格式（含扫描 PDF）直接框选公式或图表交给视觉模型拆解、翻译或存为笔记。</sub>
</p>

### 双向锚定笔记
<p align="center">
  <img src="./docs/screenshots/06-note-hover.png" width="84%" alt="MoonBeam 锚定笔记悬停卡片" />
  <br />
  <sub>8 色荧光/下划线标记，悬停即看含公式批注与原地编辑，跨分段/跨页精准跳回原文并支持带图导出 <code>.md</code>。</sub>
</p>

### 多会话问答与联网查证
<p align="center">
  <img src="./docs/readme/chat-zh-CN.svg" width="100%" alt="MoonBeam 多会话文档问答与联网查证动图" />
  <br />
  <sub>每篇文档独立多会话与前缀复用，文档站内切页问答不断流、可点击跨页引用；支持自动上下文、7 种联网搜索引擎与原文依据定位，右侧栏还可切换为自由悬浮窗。</sub>
</p>

### 暖纸配色与独立排版
<p align="center">
  <img src="./docs/readme/themes-zh-CN.svg" width="100%" alt="MoonBeam 纸色、强调色、深色模式与字号纸宽调节动图" />
  <br />
  <sub>浅/深色同步 Mermaid，5 套纸张底色、7 套强调色 + 自由取色、界面字号独立缩放（50%–200%）与视口锚定缩放。</sub>
</p>

---

<a name="features"></a>

## 功能一览

| 领域 | 核心能力 |
| --- | --- |
| **阅读引擎** | `.pdf` / `.md` / `.docx` / `.txt` / `.epub` 五格式统一书库；EPUB 封面/图片/多级目录解析；8 种编码自动识别；KaTeX、Mermaid、Callout、中文加粗修复、本地图片与 `.md` 双链导入；长文虚拟化、全格式连续滚动/左右翻页与 PDF 懒回收；<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>F</kbd> 全格式查找与锚定缩放；**Sphinx 文档站**（桌面端与 Android 端 URL 导入、增量原子同步、层级目录树、中文二元 FTS5 全站检索与按需/全量离线图片缓存，其他框架支持插件扩展）。 |
| **漫画阅读** | 跨端原生 `.cbz` / `.zip` 流式读取（直接解析 ZIP 目录，不整包解压）与本地图片文件夹；连续竖向长条 / 单页 / 智能双页跨页，支持 RTL / LTR、单独封面与宽跨页独占一屏；<kbd>Alt</kbd> 拖拽框选对白，交给视觉模型翻译或解释；笔记按页面归一化坐标锚定，懒加载章节时自动重映射页码。 |
| **在线漫画** | 桌面端与 Android 端粘贴链接导入；内置开放标准 **Comic Feed JSON** 与 **OPDS 1.2 + Page Streaming**（适配 Komga / Kavita / Lanraragi）；章节按需懒加载、增量同步（ETag / 304）、边看边缓存与整话离线缓存；图源凭据按端加密存储（桌面 `safeStorage`、Android Keystore）；社区插件可通过 `comics:source` 扩展图源，**本仓库不内置任何第三方漫画站爬虫**（见 [漫画图源插件指南](./docs/comic-source-plugin-guide.md)）。 |
| **AI 精读** | 划词微气泡、全格式框选识图、多会话文档问答、**文档站跨页伴读**（同站切页不断流、可点击 `[原文 N]` 跨页定位）、7 种联网搜索（DuckDuckGo / 百度 / 自定义 AI / Tavily / Serper / 博查 / SearXNG）、12 个内置 OpenAI 兼容服务商 + 自定义服务商 + 本机免密 Ollama / LM Studio、主力/快速/视觉分流、**Prompt Cache 前缀复用优化**与 5 套自定义提示词。 |
| **笔记与书架** | 8 色双样式高亮、悬停卡编辑、双向闪烁定位与带图 `.md` 导出；精装书架（自定义封面、重命名、筛选排序、文件夹拖入去重、**粘贴链接导入文档站**，含进度/取消/重同步/离线图片缓存）、层级目录树、AI 全文导读与月度阅读日历。 |
| **外观与布局** | 浅/深色同步、5 纸色、7 强调色 + 取色器、本机字体选择、独立界面字号、可调宽抽屉、自由浮动右栏与统一下拉菜单。 |
| **插件与更新** | 社区插件市场（含 jsDelivr/离线回退）、GitHub 直装与本地 `.zip` 安装、Plugin SDK v2（14 项精细权限，支持书库只读、笔记写入、阅读器导航与事件、流式/识图 AI、免 CORS 网络代理，以及 `sites:profile` 文档站适配器与 `comics:source` 漫画图源扩展）与插件设置面板（见 [开发教程](./docs/plugins/TUTORIAL.md) 与 [SDK 参考](./docs/plugins/SDK_REFERENCE.md)）；启动静默检查更新与五端应用内自动下载、SHA-256 校验和一键安装，全局远程请求遵循系统代理。 |

---

<a name="tour"></a>

## 界面一览

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" width="94%" alt="MoonBeam 暖纸精读界面" />
  <br />
  <sub><strong>暖纸正文</strong> —— Callout、KaTeX 公式、中文加粗、锚定高亮与 Mermaid 流程图。</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/02-bookshelf.png" width="94%" alt="MoonBeam 五格式精装书架" />
  <br />
  <sub><strong>精装书架</strong> —— 继续阅读横幅、EPUB/PDF 封面、五格式管理与阅读日历入口。</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/09-epub-reader.png" width="94%" alt="MoonBeam 原生 EPUB 阅读与目录树" />
  <br />
  <sub><strong>原生 EPUB 阅读</strong> —— 自动解包内嵌插图与多级章节目录。</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/03-workspace-light.png" width="94%" alt="MoonBeam 浅色三栏工作区" />
  <br />
  <sub><strong>浅色工作区</strong> —— 左侧书库、正文、右侧多会话联网问答与脉络目录。</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/04-workspace-dark.png" width="94%" alt="MoonBeam 深色工作区与阅读日历" />
  <br />
  <sub><strong>深色工作区与日历</strong> —— 全界面与 Mermaid 同步暗色，底栏回看每日阅读时长。</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/07-settings.png" width="100%" alt="MoonBeam 多服务商模型接口设置" /><br />
      <sub><strong>模型接口</strong> —— 12 个内置服务商 + 自定义与独立视觉模型。</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/08-plugins.png" width="100%" alt="MoonBeam 社区插件市场" /><br />
      <sub><strong>社区插件市场</strong> —— 分类筛选、权限声明与 <code>owner/repo</code> 直装。</sub>
    </td>
  </tr>
</table>

---

<a name="quick-start"></a>

## 快速上手

1. **安装**：在 [GitHub Releases](https://github.com/yelle233/MoonBeam/releases/latest) 下载对应安装包：
   - **Windows (x64)**：`MoonBeam-*-windows-x64.exe`
   - **macOS (Apple / Intel)**：`MoonBeam-*-macos-arm64.dmg` / `x64.dmg`（或 `.zip`）
   - **Ubuntu 22.04 / 24.04 / 26.04 (`amd64`)**：`sudo apt install ./MoonBeam-*-linux-amd64.deb`
   - **Android 8.0+**：`MoonBeam-*-android.apk`（下载后直接安装，支持系统分享导入文档）
2. **导入**：拖入 `.pdf` / `.md` / `.docx` / `.txt` / `.epub` / `.cbz` / `.zip` 文件或文件夹，或在空书架点 **「阅读示例」**；点 `+` 可选择：**「导入漫画目录…」**（桌面端）/ **「导入漫画文件夹」**（Android，本地漫画图片文件夹）、**「粘贴链接…」**（在线 Sphinx 文档站）、**「导入漫画网址…」**（在线漫画，Comic Feed JSON / OPDS 1.2，如 Komga、Kavita）。
3. **连接模型（可选）**：打开 **「设置 → 模型接口」**，选服务商（或 `+ 新增服务商`），填 Base URL 与 Key（本机 Ollama / LM Studio 免密），获取模型并测试连接后保存；离线阅读、高亮笔记、查找与导出无需配置模型。

---

<a name="shortcuts"></a>

## 快捷键

| 操作 | Windows / Linux | macOS |
| :--- | :--- | :--- |
| 导入文档 | <kbd>Ctrl</kbd>+<kbd>O</kbd> | <kbd>⌘</kbd>+<kbd>O</kbd> |
| 开关左侧栏 / 右侧栏 | <kbd>Ctrl</kbd>+<kbd>B</kbd> / <kbd>Ctrl</kbd>+<kbd>L</kbd> | <kbd>⌘</kbd>+<kbd>B</kbd> / <kbd>⌘</kbd>+<kbd>L</kbd> |
| 文档内查找（<kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd> 跳转） | <kbd>Ctrl</kbd>+<kbd>F</kbd> | <kbd>⌘</kbd>+<kbd>F</kbd> |
| 锚定缩放 / 框选识图 | <kbd>Ctrl</kbd>+滚轮 / <kbd>Alt</kbd>+拖拽 | <kbd>⌘</kbd>+滚轮 / <kbd>⌥</kbd>+拖拽 |
| PDF 平移 / 单页翻页 | <kbd>Space</kbd>+拖拽 / <kbd>←</kbd> <kbd>→</kbd> | <kbd>Space</kbd>+拖拽 / <kbd>←</kbd> <kbd>→</kbd> |
| 浮窗保存笔记 / 全屏 / 收起弹层 | <kbd>Ctrl</kbd>+<kbd>Enter</kbd> / <kbd>F11</kbd> / <kbd>Esc</kbd> | <kbd>⌘</kbd>+<kbd>Enter</kbd> / <kbd>⌃⌘F</kbd> / <kbd>Esc</kbd> |
| 漫画翻页 | <kbd>←</kbd> <kbd>→</kbd> / <kbd>PageUp</kbd> <kbd>PageDown</kbd> / <kbd>Space</kbd> | 同左 |
| 漫画框选对白（<kbd>Esc</kbd> 取消） | <kbd>Alt</kbd>+拖拽 | <kbd>⌥</kbd>+拖拽 |

---

## 隐私与本地数据

| Windows | macOS | Linux | Android |
| :--- | :--- | :--- | :--- |
| `%APPDATA%\MoonBeam\` | `~/Library/Application Support/MoonBeam/` | `${XDG_CONFIG_HOME:-$HOME/.config}/MoonBeam/` | 应用私有数据目录 |

- 文档、索引、笔记、会话与日历均存在本地（桌面端可用 `MOONBEAM_DATA_DIR` 重定向；窗口布局、单文档编码与漫画阅读偏好存在 `localStorage`）。漫画的目录清单与离线页面缓存存于应用数据目录下的 `files/<文档ID>-assets/`。
- 无账号、无遥测；API Key 与在线漫画图源凭据仅留在本地（桌面端由 Electron `safeStorage` 加密，Android 端由 Keystore 加密，界面永远不回显明文）。
- 桌面端出站请求经 Electron `net` 遵循系统代理（本机回环直连），仅发生在：触发 AI/测试连接、开启「联网搜索」（发送文档标题与问题）、启动检查与应用内下载 GitHub 更新（可关）与「关于月光」拉取贡献者、导入/同步在线文档站与在线漫画图源及其图片缓存（含同源与内网地址的 SSRF 防护）、以及使用插件市场或含网络/AI 权限的插件。

---

<a name="architecture"></a>
<a name="development"></a>

## 源码构建与技术栈

基于 **Electron 35 + React 19 + TypeScript + Vite 6 + Node 内置 `node:sqlite`**（桌面端）与 **Kotlin + Android WebView + Gradle**（Android 端），文档渲染使用 `pdfjs-dist`、`marked`、`katex`、`mermaid`、`mammoth`、`linkedom`，推荐使用 **Node.js 22**：

```bash
git clone https://github.com/yelle233/MoonBeam.git && cd MoonBeam
npm ci && npm run dev
```

```bash
npm run typecheck && npm test   # 类型检查（含移动端）+ 自动化测试
npm run build:win               # 或 build:mac:apple / build:mac:intel / build:linux / build:android
```

<details>
<summary><strong>目录结构与 CI 发布流程</strong></summary>

```text
MoonBeam/
├── src/main/           # 桌面主进程：SQLite/FTS5、EPUB 解析、CBZ 归档、IPC、LLM 网关、联网搜索、文档站引擎（sites/）、在线漫画服务（comicRemoteService.ts）、更新与应用内安装、代理、插件管理
├── src/preload/        # 上下文隔离 window.api 桥接
├── src/shared/         # 桌面与移动共享类型、12 个服务商预设、外观令牌、8 色高亮、编码识别、插件权限与在线漫画图源（comics/）
├── src/renderer/src/   # 桌面界面组件（含漫画阅读器 ComicReader）+ 阅读/虚拟化/锚定缩放/查找/插件引擎
├── src/mobile/         # Android 移动端 React 界面（含漫画阅读器与在线漫画图源 Sheet）与原生桥接层
├── android/            # Kotlin Android 原生壳、SQLite 存储、漫画归档（ComicArchive）、AI 网关、插件管理与 Gradle 工程
├── examples/           # 官方示例插件（reading-companion-plugin）
├── tests/              # 自动化冒烟、回归、文档站与漫画测试（smoke.mjs、docsite.test.mjs、comic.test.mjs、comicSources.test.mjs）
└── .github/workflows/  # 五端构建（Win/macOS×2/Linux/Android）、Ubuntu 容器校验、APK 签名校验与 Tag 发布（7 安装包 + latest.json）
```

</details>

---

## 常见问题

- **文本问答正常但框选识图报错？** — 在「设置 → 模型接口 → 视觉模型」单独指定多模态模型，无需替换主力模型。
- **扫描版 PDF 无法划词？** — 按住 <kbd>Alt</kbd>（macOS <kbd>⌥</kbd>）拖拽或点顶栏「框选识别」直接框选识图。
- **Ubuntu 关闭行为与卸载？** — 默认直接退出（可在「设置 → 联网与窗口」改托盘）；`sudo apt purge moonbeam` 卸载时保留个人数据。
- **漫画格式不支持？** — 仅支持 `.cbz` / `.zip`（标准 ZIP 结构）与图片文件夹；`.cbr`、RAR、7z（包括只改了后缀的文件）会被拒绝，请先转换为 ZIP / CBZ 再导入。
- **自建 Komga / Kavita 的 OPDS 无法导入？** — 在导入弹窗的「图源认证设置」中选择 `OPDS 1.2 + Page Streaming`，填写账号密码、API Key，或 `X-API-Key`，再粘贴系列的 OPDS 1.2 链接；局域网地址仅在显式导入时放行。
- **在线漫画提示需要人机验证？** — MoonBeam 不会绕过 Cloudflare、hCaptcha 或 reCAPTCHA，请在浏览器完成验证后重试。

---

<a name="contributors"></a>

## 贡献者

欢迎提 [Issue](https://github.com/yelle233/MoonBeam/issues) 或 PR（提交前请运行 `npm run typecheck && npm test`）。

<a href="https://github.com/yelle233/MoonBeam/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=yelle233/MoonBeam" alt="MoonBeam 贡献者头像墙" />
</a>

---

<a name="star-history"></a>

## Star History

<a href="https://www.star-history.com/#yelle233/MoonBeam&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=yelle233/MoonBeam&amp;type=date&amp;theme=dark&amp;legend=top-left&amp;v=20261213" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=yelle233/MoonBeam&amp;type=date&amp;legend=top-left&amp;v=20261213" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=yelle233/MoonBeam&amp;type=date&amp;legend=top-left&amp;v=20261213" />
  </picture>
</a>

---

## 致谢

感谢 [Electron](https://www.electronjs.org/)、[electron-vite](https://electron-vite.org/)、[React](https://react.dev/)、[PDF.js](https://mozilla.github.io/pdf.js/)、[marked](https://marked.js.org/)、[KaTeX](https://katex.org/)、[Mermaid](https://mermaid.js.org/)、[mammoth.js](https://github.com/mwilliamson/mammoth.js)、[linkedom](https://github.com/WebReflection/linkedom) 与 [Lucide](https://lucide.dev/)。

同时感谢 [LINUX DO](https://linux.do) 社区提供的交流与反馈平台。

---

## 许可证

基于 [MIT License](./LICENSE) 开源。

<sub>说明：MoonBeam 的部分架构脚手架、界面实现与双语文档在开发过程中使用了 AI 辅助。</sub>
