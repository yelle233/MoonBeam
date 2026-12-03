<div align="center">
  <img src="./resources/icon.png" width="84" alt="MoonBeam Logo" />
  <h1>MoonBeam（月光）</h1>
  <p><strong>一款“纸张优先，工具隐身”的沉浸式 AI 阅读学习工作台 —— 接入你自己的大模型 API，在阅读 <code>.pdf</code>、<code>.md</code>、<code>.docx</code>、<code>.txt</code> 资料时做到一划即问、随读随记、用完即隐。</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Version-v1.0.3-2f5e4e?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Ubuntu-2f5e4e?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square" alt="Electron" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square" alt="React" />
    <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License" />
  </p>

  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="https://github.com/yelle233/MoonBeam/releases">下载安装包 (Releases)</a>
  </p>
</div>

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" alt="MoonBeam 暖纸阅读主界面" width="95%" /><br />
  <sub>默认收起两侧抽屉的“纸张优先，工具隐身”桌面阅读工作台 —— 让 AI 像随时站在身旁的老师一样助你精读。</sub>
</p>

> **AI 辅助开发声明**：本项目在开发过程中使用了 AI 辅助编写与设计（包括架构实现、界面交互组件及双语文档整理）。

---

## 一、概述：为什么需要 MoonBeam（月光）

在自主学习论文、技术文档或专业书籍时，**理解的卡点往往发生在一瞬间** —— 可能只是一个陌生的英文术语、一句绕口的长难句、一个突然冒出来的公式符号，或是一张看不懂的数据流向图。

然而在日常阅读中，遇到这些卡点时常常伴随着繁琐的操作摩擦：需要把片段复制出来、重新交代上下文背景、在翻译/检索/笔记之间频繁切换窗口，回头还要重新寻找刚才读到哪一行。

**MoonBeam（月光）** 的设计初衷，就是把 **阅读、查词、问老师、梳理架构、联网查证、做笔记** 收敛进同一张干净的电子纸张里，消除从“产生疑惑”到“彻底弄懂”之间的一切多余步骤。

---

## 二、核心痛点与 MoonBeam 的解决之道

### 痛点一：小问题却要“大动干戈”的提问成本高

在阅读论文或长文档时，哪怕只是在第 14 页卡在一个小词或小句上，常规向 AI 求助的流程依然非常沉重：

1. **搬运成本高**：为了问一句细节，需要切换窗口把几十页 PDF 或大段文本复制/上传过去；
2. **反复交代语境**：只为问一句 `gradient saturation` 为什么发生，还得手动描述“请看第 2.1 节最后一段，这里的 X 指代什么”；
3. **等待与浪费**：每次提问都要重新塞入大段无关正文，响应慢且 Token 消耗高；
4. **心理放弃效应**：因为“问一次太麻烦”而干脆跳过小疑惑，小盲区越积越多，读到后面彻底脱节。

#### MoonBeam 如何解决

- **原生划词微气泡**：选中任意文本，鼠标旁即刻弹出 `[译]` `[释]` `[记]` `[问]`，把提问压缩到 1 秒钟以内。
- **自动分级上下文工程**：后台自动打包当前文档标题、全文骨架与前后段落语境，无需手写冗余提示词。
- **双模型智能分流**：简单翻译与术语速查路由给轻量极速模型，复杂推导和识图交给主力/多模态模型，**问小问题不肉疼、不等待**。

<p align="center">
  <img src="./docs/screenshots/02-selection-popover.png" alt="MoonBeam 划词悬浮窗与内联追问" width="90%" /><br />
  <sub>划词与框选后原地呼出的紧凑微气泡，支持干净译文、精简解释、记笔记与多轮连续追问。</sub>
</p>

---

### 痛点二：多步操作频繁打断阅读心流

深度阅读最宝贵的状态是 **心流 (Flow)** —— 大脑需要在工作记忆中保持前文的推导逻辑。如果在阅读、查词、问原理、搜背景、记笔记之间频繁切屏，真正消耗精力的往往不是知识本身，而是每次切换后的注意力重建成本。

```mermaid
flowchart LR
    S1["居中纸张沉浸阅读"] -->|"划词或 Alt+拖拽框选"| S2["原位译词 / 解释 / 识图"]
    S2 -->|"点击空白处即刻收起"| S1
    S2 -->|"需要深挖时滑出侧栏"| S3["右侧问答与联网查证"]
    S3 -->|"一键沉淀并锚定原文"| S4["内置文档笔记"]
```

#### 三层渐进式交互，单窗沉浸闭环

1. **轻量问题（原位微气泡）**：点 `[译]` 或 `[释]` 在划词旁展开流式卡片，看完点击空白处即刻消失，视线不离当前行。
2. **重量追问（原位 `[问]` 或右侧抽屉 `Ctrl + L`）**：需要深挖时直接在悬浮窗连续追问，或滑出「问答」侧栏携带全文检索与联网结果深入讨论。
3. **知识沉淀（一键入笔记）**：回答一键收进对应文档并锚定原文位置，在同一窗口内完成复盘整理。

<p align="center">
  <img src="./docs/screenshots/03-note-hover.png" alt="MoonBeam 笔记悬停预览卡片" width="90%" /><br />
  <sub>鼠标悬停在高亮词上即刻浮出预览卡片，支持原地编辑、8 色切换与一键跳回原文。</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/04-workspace-light.png" alt="MoonBeam 暖纸双侧栏工作区" width="90%" /><br />
  <sub>统一浅色暖纸双侧栏工作区：左侧可折叠全文导读与目录，右侧基于 FTS5 的问答与联网检索（支持一键同步切换深色模式）。</sub>
</p>

---

## 三、延伸扫除的其余 5 类高频学习障碍

1. **公式与图表复制乱码**：在任意支持格式（PDF / MD / DOCX / TXT）按住 `Alt + 拖拽` 或点顶栏「框选识别」，高清截图直发多模态模型拆解符号或直接翻译。
2. **长文档难以把握全局**：左侧「脉络」抽屉（`Ctrl + B`）一键生成可折叠的 **AI 全文导读**，先搭结构再精读。
3. **缺少外部前置背景**：右侧「问答」栏支持 **按需联网检索**（内置 **百度搜索、自定义 AI 搜索引擎、DuckDuckGo、Tavily、Serper、博查 Bocha、SearXNG**），结合资料回答并附带来源链接。
4. **笔记与原文脱节**：笔记与流式文本偏移或 PDF 归一化坐标双向锚定，点击笔记条目跳回原文并高亮闪烁，支持一键导出标准 Markdown。
5. **多格式与多模型自由切换**：统一支持 `.pdf`、`.md`、`.docx`、`.txt`，并内置 **12+ 模型预设与自定义保存**（OpenAI、Gemini、OpenRouter、DeepSeek、通义千问、智谱 GLM、Kimi、火山方舟、硅基流动、Groq、本地 Ollama、LM Studio），支持自定义全套提示词。

---

## 四、核心能力与设计特点

| 核心能力 | 具体体现与用户价值 |
| :--- | :--- |
| **克制的无干扰阅读界面** | 默认收起复杂面板，提供同帧切换的日间暖纸与夜间暗纸、自绘一体化顶栏、KaTeX 公式排版与连续/单页 PDF 模式。 |
| **零摩擦的上下文提问** | 划词微气泡 + 自动分级上下文 + `Alt + 拖拽` 框选识图，将单次求助成本降到最低，实现“指哪问哪”。 |
| **速度、质量与费用兼顾** | 双模型分流将轻量模型用于瞬时译词，主力/多模态模型用于公式拆解与导读总结，省 Token 且高响应。 |
| **多格式统一底座与闭环笔记** | `.pdf`、`.md`、`.docx`、`.txt` 共用同一套脉络导读、问答与双向锚定笔记体系，支持导出 `.md` 备份。 |
| **桌面端本地隐私与毫秒检索** | 基于 Electron + `node:sqlite` FTS5 全文检索 + 系统密钥存储（`safeStorage`）系统级加密存储 API Key，支持最小化至系统托盘 / 菜单栏。 |

<p align="center">
  <img src="./docs/screenshots/05-settings.png" alt="MoonBeam 模型预设与参数设置界面" width="90%" /><br />
  <sub>12+ 主流大模型预设与自定义保存，并支持全部 5 类系统提示词与多搜索引擎自由定制。</sub>
</p>

---

## 五、典型使用场景

- **场景 A：精读英文顶会 PDF 论文**：导入论文先点「生成脉络」摸清贡献与实验结构 → 生词长难句划词点 `[译]` 秒懂不跳页 → 复杂 Loss 公式或架构图按住 `Alt` 框选截图由多模态模型逐项拆解 → 关键结论一键收进笔记。
- **场景 B：学习开源技术文档 / Markdown 笔记**：拖入 `.md` 教程享受 KaTeX 公式与代码高亮纸张排版 → 抽象概念划词点 `[释]` 结合前文举例 → 仍有疑问点 `[问]` 连续追问或开启联网查证直至彻底理解。
- **场景 C：消化长篇 Word / TXT 行业资料**：导入 `.docx` 报告或 `.txt` 资料自动转为电子书排版并提取目录 → 通过可折叠全文导读锁定重点章节 → 随读随记并导出标准 Markdown 学习摘要。

---

## 六、快捷键、下载与本地构建

| 快捷键（Windows / macOS） | 功能 |
| :--- | :--- |
| `Ctrl + B` / `⌘ + B` | 切换左侧抽屉（全文导读与本地文档库） |
| `Ctrl + L` / `⌘ + L` | 切换右侧抽屉（问答面板与笔记列表） |
| `Ctrl + O` / `⌘ + O` | 导入本地文档（支持 `.pdf` / `.md` / `.docx` / `.txt`） |
| `Alt + 鼠标拖拽` / `⌥ + 鼠标拖拽` | 框选区域进行翻译或解释 |
| `F11` / `⌃ + ⌘ + F` | 切换全屏专注阅读 |
| `⌘ + ,`（macOS） | 打开设置 |
| `Esc` | 关闭设置、悬浮窗、悬停笔记或退出框选模式 |

### 下载与源码构建

在 [GitHub Releases](https://github.com/yelle233/MoonBeam/releases) 选择对应平台的安装包。

| 平台 | 安装包 |
| :--- | :--- |
| Windows 10/11 x64 | NSIS 安装包（`.exe`） |
| macOS Apple Silicon（`arm64`） | `arm64` 版 `.dmg` 或 `.zip` |
| macOS Intel（`x64`） | `x64` 版 `.dmg` 或 `.zip` |
| Ubuntu 22.04 / 24.04 / 26.04（`amd64`） | `.deb` |

Ubuntu 下用 `sudo apt install ./<安装包名>.deb` 安装，用 `sudo apt purge moonbeam` 卸载。关闭窗口默认退出，可在「设置」中改为最小化到系统托盘。若桌面占用了 `Alt + 拖拽`，可点击顶栏「框选识别」。可通过 `ELECTRON_OZONE_PLATFORM_HINT=auto` 启用 Wayland 原生缩放。

源码构建需要 Node.js 22 或以上。请在对应操作系统执行打包命令。

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev              # 开发模式
npm run typecheck        # 类型检查
npm test                 # 冒烟测试
npm run build:win        # Windows x64 .exe
npm run build:mac:apple  # Apple Silicon .dmg 与 .zip
npm run build:mac:intel  # Intel Mac .dmg 与 .zip
npm run build:linux      # Ubuntu amd64 .deb
```

本地数据目录分别为 Windows 的 `%APPDATA%\MoonBeam\`、macOS 的 `~/Library/Application Support/MoonBeam/` 和 Linux 的 `~/.config/MoonBeam/`，可用 `MOONBEAM_DATA_DIR` 自定义。

### CI 与版本发布

推送到 `dev` 或 `main`，以及向这两个分支提交 PR，都会运行四套平台构建。安装包可在对应 Actions 运行的 **Artifacts** 中下载，文件扩展名前带有 12 位提交 SHA。

发布时同步更新 `package.json` 和 `package-lock.json` 中的版本，将版本提交合并到 `main`，再推送对应的 `v` Tag。例如版本 `1.0.4` 对应 `v1.0.4`。四套构建通过且六个安装包齐全后，Actions 会发布一个 GitHub Release。

基于 MIT 协议开源。
