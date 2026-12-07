<div align="center">
  <img src="./resources/icon.png" width="88" alt="MoonBeam 图标" />
  <h1>MoonBeam（月光）</h1>
  <p><strong>本地优先、纸张至上的桌面端 AI 精读工作空间——专为论文、技术文档与长文深度阅读打造。</strong></p>
  <p>一划即问 · 框选公式图表 · 随读随记双向锚定 · 用完即隐不打断心流</p>

  <p>
    <a href="https://github.com/yelle233/MoonBeam/releases">
      <img src="https://img.shields.io/github/v/release/yelle233/MoonBeam?color=2f5e4e&amp;style=flat-square" alt="最新版本" />
    </a>
    <a href="https://github.com/yelle233/MoonBeam/actions/workflows/build.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/yelle233/MoonBeam/build.yml?branch=main&amp;label=build&amp;style=flat-square" alt="构建状态" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Ubuntu-2f5e4e?style=flat-square" alt="支持平台" />
    <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square" alt="Electron 35" />
    <img src="https://img.shields.io/badge/React-19-20232A?style=flat-square" alt="React 19" />
    <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT 协议" />
  </p>

  <p>
    <a href="https://moonbeamapp.app/"><strong>官网与使用文档</strong></a> ·
    <a href="https://github.com/yelle233/MoonBeam/releases"><strong>下载安装包</strong></a> ·
    <a href="https://github.com/yelle233/MoonBeam-Plugins"><strong>插件市场索引</strong></a> ·
    <a href="#features">核心特性</a> ·
    <a href="#quick-start">快速上手</a> ·
    <a href="#shortcuts">快捷键</a> ·
    <a href="#architecture">技术架构</a> ·
    <a href="#development">源码构建</a> ·
    <a href="./README.md"><strong>English</strong></a>
  </p>
</div>

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" alt="MoonBeam 暖纸阅读界面，展示 Callout、KaTeX 公式、中文加粗、高亮标注与 Mermaid 流程图" width="96%" />
  <br />
  <sub><strong>平时只看正文，工具按需呼出</strong> —— 在温润纸张版面上原生呈现 KaTeX 公式、Mermaid 流程图、Callout 折叠块与锚定高亮。</sub>
</p>

---

## 项目简介

精读学术论文、技术文档或专业书籍时，理解卡点往往发生在一瞬间：一个陌生术语、一行复杂公式、一张无法复制的架构图，或是一条想记在原文旁的批注。在 PDF 阅读器、翻译软件、浏览器、AI 聊天页和笔记应用之间来回切换，会不断打断阅读心流。

**MoonBeam（月光）** 将 **多格式精读、原位划词 AI、框选公式识图、多会话文档问答、双向锚定笔记与阅读日历** 收敛进一个本地优先的桌面阅读器——基于 Electron、React 与 SQLite FTS5 构建，数据完全留在本地，支持任意 OpenAI 兼容模型（BYOK）及本地 Ollama / LM Studio。

---

<a name="features"></a>

## 核心特性

### 纸张优先的多格式阅读引擎
- **四格式统一书库**：原生支持 `.pdf`、`.md` / `.markdown`、`.docx` 与 `.txt` 文档导入、归档与续读。
- **完备的 Markdown 扩展渲染**：内置 **KaTeX** 行内与块级公式、**Mermaid** 流程图（自动适配日/夜间配色）、Obsidian 风格 **Callout**（`[!note]`、`[!tip]`、`[!example]-/+` 折叠块）、**中文标点加粗边界修复**、导入自动打包本地图片，以及 `[[#标题]]` / `#锚点` 页内目录跳转。
- **长文档与大 PDF 高性能渲染**：超长流式文档自动启用视口虚拟化；大体积 PDF 支持离屏 Canvas 内存回收、连续/单页切换、适应宽度缩放、丝滑横向平移与增量后台 FTS5 索引。
- **克制且可定制的排版系统**：日间暖纸与深色暗纸同步切换、5 套纸张底色、自定义强调色、系统与自定义字体选择、可调纸宽与页边距。

### 零摩擦的原位 AI 精读闭环
- **划词微气泡**：选中任意术语或段落，原位呼出 **翻译（`译`）**、**解释（`释`）**、**记笔记（`记`）** 与 **内联追问（`问`）**，看完即隐。
- **框选公式与图表识图（`Alt + 拖拽`）**：在任意格式（含扫描版 PDF）框选公式、代码或示意图，直发多模态模型拆解或翻译。
- **多会话文档问答与联网查证**：每篇文档支持独立多会话持久化、前缀缓存友好的上下文预算管理、可选 **联网搜索**（支持 DuckDuckGo、百度搜索、Tavily、Serper、博查 Bocha、SearXNG 及自定义 AI 搜索）与快捷切换模型服务商。
- **双模型分流与 12+ 服务商预设**：翻译等轻量任务走快速模型，深度讲解与识图走主力模型；各服务商独立配置并加密保存密钥，内置 OpenAI、DeepSeek、Gemini、Claude、通义千问、智谱 GLM、Kimi、硅基流动、火山方舟、OpenRouter、Groq、自定义中转站及本机免密 **Ollama / LM Studio**。

### 知识沉淀与阅读习惯追踪
- **双向锚定笔记**：8 种高亮配色、荧光高亮与下划线双样式、悬停预览编辑卡片、跨虚拟分段精准跳回原文并闪烁定位，支持一键导出标准 Markdown（自动携带截图资源）。
- **书架、脉络与阅读日历**：支持自定义封面、收藏、搜索与格式/排序筛选的精装书架；可折叠层级目录树与 AI 全文架构导读；内置阅读日历按天统计每份文档的阅读时长。
- **独立插件扩展与中央社区市场**：支持通过 `.zip` 插件包本地安装、输入 `owner/repo` 从 GitHub 仓库直接安装测试，或从 [MoonBeam-Plugins](https://github.com/yelle233/MoonBeam-Plugins) 社区市场一键下载安装。市场索引由 Issue 自动校验生成 PR 并每 6 小时同步版本、Release 资产与 Star 数（含 jsDelivr CDN 回退）。开发者可查阅 [插件开发教程](./docs/plugins/TUTORIAL.md) 与 [官方使用文档](https://moonbeamapp.app/)。
- **本地优先与安全存储**：文档、检索索引、笔记、对话与阅读记录全部本地存储于 SQLite；API Key 通过操作系统级密钥库（`safeStorage`）加密保存。

---

## 界面一览

### 精装书架与文档管理
<p align="center">
  <img src="./docs/screenshots/02-bookshelf.png" alt="MoonBeam 书架首页，展示继续阅读横幅、精装封面卡片、收藏与进度" width="94%" />
  <br />
  <sub>一键续读最近文档，支持自定义封面、格式筛选与排序，跨 PDF / Markdown / Word / TXT 统一管理学习资料。</sub>
</p>

### 原位划词气泡与锚定笔记悬停卡片
<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/05-selection-popover.png" alt="划词悬浮气泡：翻译、解释、记笔记与原位追问" width="100%" /><br />
      <sub><strong>原位划词微气泡</strong> —— 视线不离当前段落，即刻完成译词、解释、标注与多轮追问。</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/06-note-hover.png" alt="笔记悬停预览与编辑卡片" width="100%" /><br />
      <sub><strong>锚定笔记悬停卡</strong> —— 悬停高亮即可查阅含公式批注、切换 8 色/下划线样式或一键编辑。</sub>
    </td>
  </tr>
</table>

### 完整精读工作区（日间暖纸 & 深色护眼）
<p align="center">
  <img src="./docs/screenshots/03-workspace-light.png" alt="MoonBeam 浅色暖纸双侧栏工作区：左侧书库、正文、右侧多会话问答与底部脉络" width="94%" />
  <br />
  <sub><strong>浅色暖纸双侧栏工作区</strong> —— 可调宽文档抽屉、多会话 AI 问答（含联网来源与公式渲染）及右下可折叠层级目录树。</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/04-workspace-dark.png" alt="MoonBeam 深色护眼工作区，展示深色 Mermaid 图表与阅读日历" width="94%" />
  <br />
  <sub><strong>深色护眼工作区与阅读日历</strong> —— 全界面与 Mermaid 流程图自动同步深色配色，底栏「日历」随时回看每日阅读时长。</sub>
</p>

### 多服务商独立模型配置
<p align="center">
  <img src="./docs/screenshots/07-settings.png" alt="MoonBeam 设置窗口，支持独立多服务商、获取模型列表与测试连接" width="88%" />
  <br />
  <sub><strong>独立多服务商配置</strong> —— 每个服务商独立加密存 Key，支持一键拉取模型列表、测试连接、自定义全套提示词与本地 Ollama / LM Studio 免密直连。</sub>
</p>

---

<a name="quick-start"></a>

## 快速上手

### 1. 下载与安装

前往 [GitHub Releases](https://github.com/yelle233/MoonBeam/releases) 下载对应平台的安装包：

| 平台 | 安装包文件 | 安装方式 |
| :--- | :--- | :--- |
| **Windows 10/11 (x64)** | `MoonBeam-1.0.6-windows-x64.exe` | 双击运行安装向导即可。 |
| **macOS Apple 芯片** | `MoonBeam-1.0.6-macos-arm64.dmg` / `.zip` | 打开 DMG（或解压 ZIP），将 `MoonBeam.app` 拖入「应用程序」。 |
| **macOS Intel 芯片** | `MoonBeam-1.0.6-macos-x64.dmg` / `.zip` | 打开 DMG（或解压 ZIP），将 `MoonBeam.app` 拖入「应用程序」。 |
| **Ubuntu 22.04 / 24.04 / 26.04 (`amd64`)** | `MoonBeam-1.0.6-linux-amd64.deb` | 在下载目录运行 `sudo apt install ./MoonBeam-1.0.6-linux-amd64.deb`。 |

> 离线阅读、划词高亮、手写笔记、目录导航与导出 Markdown 均可直接使用，无需配置 AI 模型。

### 2. 导入文档
- 将 `.pdf`、`.md`、`.docx` 或 `.txt` 文件直接拖入窗口、点击 **「导入文档」**，或在空书架点击 **「阅读示例」** 立即体验。

### 3. 连接你的 AI 模型（可选）
1. 打开 **「设置」→「模型接口」**。
2. 选择内置服务商（或点 **「+ 新增服务商」**），填写 **Base URL** 与 **API Key**（本机回环地址的 `Ollama` / `LM Studio` 无需填写密钥）。
3. 点击 **「获取模型」** 选择或手动填入 **主力模型** / **快速模型**，点击 **「测试连接」** 通过后点击 **「保存设置」**。

---

<a name="shortcuts"></a>

## 快捷键

| 操作 | Windows / Linux | macOS |
| :--- | :--- | :--- |
| 导入文档 | `Ctrl + O` | `⌘ + O` |
| 展开 / 收起左侧文档栏 | `Ctrl + B` | `⌘ + B` |
| 展开 / 收起右侧问答与笔记栏 | `Ctrl + L` | `⌘ + L` |
| 缩放阅读视图 | `Ctrl + 滚轮` | `⌘ + 滚轮` |
| 框选区域识图 / 翻译 | `Alt + 鼠标拖拽` | `⌥ + 鼠标拖拽` |
| 放大 PDF 横向平移 | `Space + 拖拽` / 中键拖拽 / `Shift + 滚轮` | `Space + 拖拽` / 中键拖拽 / `Shift + 滚轮` |
| 切换全屏阅读 | `F11` | `⌃ + ⌘ + F` |
| 打开设置 | 顶栏齿轮图标 | `⌘ + ,` |
| 关闭弹层 / 退出框选 | `Esc` | `Esc` |

---

<a name="architecture"></a>

## 技术栈与项目结构

| 层级 | 核心技术 |
| :--- | :--- |
| **桌面容器与打包** | Electron 35、electron-vite 3、electron-builder |
| **前端与文档渲染** | React 19、TypeScript、Vite 6、`pdfjs-dist`、`marked`、`katex`、`mermaid`、`mammoth`、`lucide-react` |
| **本地存储与检索** | Node 内置 `node:sqlite`（WAL + FTS5 全文索引与中文 Bigram 召回）、Electron `safeStorage` |

```text
MoonBeam/
├── src/
│   ├── main/           # Electron 主进程：SQLite 数据库、IPC、LLM 流式网关、联网搜索、设置加密、MD 资源打包
│   ├── preload/        # 上下文隔离的 window.api 桥接层
│   ├── shared/         # 共享类型定义、模型服务商预设、外观配色令牌、默认提示词与高亮色板
│   └── renderer/src/
│       ├── components/ # Bookshelf、FlowReader、PdfReader、RightDrawer、SelectionPopover、ReaderDock、SettingsModal
│       ├── engine/     # docParser、flowVirtualizer、mermaidRenderer、anchorUtils、prompts、readingClock
│       └── styles/     # 主题变量、暖纸排版、PDF、书架与全局样式
├── tests/              # Node 自动化冒烟与回归测试套件（41 项测试）
├── scripts/            # 图标生成、Linux AppArmor 维护脚本、CI 产物校验脚本
└── .github/workflows/  # 四端自动构建、Ubuntu 三版本并行容器 .deb 校验与 Tag 自动发布流水线
```

---

## 隐私与本地数据

所有导入文档、笔记、对话会话、FTS5 索引与阅读日历均仅保存在本机：

| 平台 | 默认数据目录 |
| :--- | :--- |
| **Windows** | `%APPDATA%\MoonBeam\` |
| **macOS** | `~/Library/Application Support/MoonBeam/` |
| **Linux** | `${XDG_CONFIG_HOME:-$HOME/.config}/MoonBeam/` |

- 可随时通过环境变量 `MOONBEAM_DATA_DIR` 指定自定义数据目录。
- 从链接导入或重新同步文档站时，MoonBeam 仅抓取所选站点范围内的内容。自托管站点可直接输入局域网 IP。
- 仅当你主动触发 AI 功能时，才会将当前选区、相关上下文或框选截图发送至你自己配置的模型端点；仅在开启「联网搜索」时，才会向你所选的搜索引擎发送检索词。

---

<a name="development"></a>

## 源码构建与开发

环境要求：**Node.js 22+**。

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev
```

### 校验与各平台打包

```bash
npm run typecheck         # 主进程、预加载脚本与渲染进程类型检查
npm test                  # 运行自动化冒烟与回归测试
npm run build             # 构建生产产物至 out/

npm run build:win         # 构建 Windows x64 安装包（.exe）
npm run build:mac:apple   # 构建 macOS Apple Silicon（.dmg 与 .zip）
npm run build:mac:intel   # 构建 macOS Intel x64（.dmg 与 .zip）
npm run build:linux       # 构建 Ubuntu / Debian amd64 安装包（.deb）
```

<details>
<summary><strong>查看 CI 与版本发布流程</strong></summary>

- 推送到 `main`、`dev` 或 `fix/**`，或向 `main` / `dev` 提交 PR 时，GitHub Actions 会自动执行类型检查、全部冒烟测试及四平台打包（Linux 端会在 Ubuntu 22.04 / 24.04 / 26.04 容器内并行验证安装、动态库、AppArmor 与 `apt purge`）。
- 发布正式版本时，同步更新 `package.json` 与 `package-lock.json` 的 `version`，并在 `main` 推送匹配的 `v` Tag（例如 `v1.0.7`），待四端全部构建通过且 6 份安装包齐全后自动发布 GitHub Release。

</details>

---

## 常见问题

- **文档能正常看，但 AI 连接失败？** — 请前往「设置 → 模型接口」核对 Base URL、API Key 和模型 ID，并点击「测试连接」。若纯文本问答正常但框选识图报错，请将「主力模型」切换为支持视觉输入的模型（如 `gpt-4o`、`gemini-2.5-flash`、`claude-3-5-sonnet`、`qwen-vl-max`）。
- **扫描版 PDF 无法划词？** — 点击顶栏「框选识别」或按住 `Alt + 拖拽` 直接框选公式、图表或扫描段落即可进行图文翻译与解释。
- **Ubuntu 端关闭窗口行为与卸载：** — 默认关闭窗口直接退出，可在「设置 → 联网与窗口」改为最小化到托盘；卸载命令为 `sudo apt purge moonbeam`（不会删除 `~/.config/MoonBeam/` 中的个人书库与笔记）。

---

## 参与贡献与开源协议

欢迎提交 Issue 反馈问题或发起 Pull Request 贡献代码！提交 PR 前请先确保本地通过 `npm run typecheck && npm test`。

本项目基于 **MIT 协议** 开源（见 `package.json`）。

<sub>说明：MoonBeam 的部分架构脚手架、界面实现与双语文档在开发过程中使用了 AI 辅助。</sub>
