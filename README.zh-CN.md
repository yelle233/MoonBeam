<div align="center">
  <img src="./resources/icon.png" width="84" alt="MoonBeam 图标" />
  <h1>MoonBeam（月光）</h1>
  <p><strong>为论文和长文档设计的桌面阅读器。划词翻译、框图提问，笔记留在原文旁。</strong></p>
  <p>支持 PDF · Markdown · Word (.docx) · TXT</p>
  <p>
    <a href="https://github.com/yelle233/MoonBeam/releases"><strong>⬇️ 下载安装包</strong></a> ·
    <a href="#quick-start">🚀 快速上手</a> ·
    <a href="#shortcuts">⌨️ 快捷键</a> ·
    <a href="./README.md">English</a>
  </p>
</div>

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" alt="MoonBeam 暖纸阅读界面，两侧面板已收起" width="95%" /><br />
  <sub>平时只看正文，需要目录、问答或笔记时再展开侧栏。</sub>
</p>

## ✨ 阅读时能做什么

- **划词即问**。选中术语或段落，在原位翻译、解释和追问。右侧「问答」支持结合文档内容继续讨论，也可以按需联网找资料。
- **框选公式和图表**。把不好复制的公式、图表或扫描页截成选区，让支持图像输入的模型解释。
- **笔记跟着原文走**。用高亮或下划线标记文本，悬停看批注，从笔记列表跳回原文，也能导出为 Markdown。
- **长文可以分几次读**。通过书架和收藏找回文档，打开「脉络」看目录和 AI 导读，打开「日历」回顾阅读记录。阅读区支持暖纸和深色主题、Markdown 公式排版，以及 PDF 连续滚动和单页模式。

<a name="quick-start"></a>

## 🚀 快速上手

### 1. 安装并打开一份文档

到 GitHub Releases 下载适合你的安装包。[打开下载页](https://github.com/yelle233/MoonBeam/releases)

| 平台 | 选择哪个文件 | 怎么安装 |
| --- | --- | --- |
| Windows 10/11 x64 | `windows-x64.exe` 结尾的安装包 | 双击，按向导安装。 |
| macOS Apple 芯片 | `macos-arm64.dmg` 或 `.zip` | 打开 DMG 并将 MoonBeam 拖入「应用程序」，或解压 ZIP 后将应用移入「应用程序」。 |
| macOS Intel 芯片 | `macos-x64.dmg` 或 `.zip` | 安装方式同上。可在「关于本机」查看芯片或处理器。 |
| Ubuntu 22.04 / 24.04 / 26.04，`amd64` | `linux-amd64.deb` 结尾的安装包 | 在下载目录运行 `sudo apt install ./<实际文件名>.deb`，替换占位文件名。 |

首次打开后，可以将文件拖入书架，或点击「导入文档」。手头没有文件时，点空书架里的「阅读示例」。**阅读、手写批注与导出笔记可直接使用，无需配置模型。**

### 2. 配置自己的 AI 模型

打开 **「设置」→「模型接口」**，选择服务商预设，或新增自定义服务商。准备服务商提供的 OpenAI 兼容接口地址、模型 ID 和所需的 API Key。

| 设置项 | 填写方式 |
| --- | --- |
| **Base URL** | 填服务商给出的兼容 API 根地址，保留地址自带的路径，例如 `/v1`。 |
| **API Key** | 填对应服务商的 Key。本机 Ollama 或 LM Studio 使用各自的本地预设时不需要填 Key，请先启动模型服务。 |
| **主力模型** | 填用于问答、解释和导读的模型 ID。需要看图时，选择支持图像输入的模型。 |
| **快速模型** | 用于划词翻译等轻量操作。只有一个可用模型时，两项都填同一个 ID。 |

可以点「获取模型」从服务商拉取列表，或直接手动输入模型 ID。点 **「测试连接」**，成功后点 **「保存设置」**，当前选中的服务商也会设为正在使用的服务商。

<p align="center">
  <img src="./docs/screenshots/05-settings.png" alt="服务商与模型接口设置界面示意" width="85%" />
</p>

想调整 AI 回答的方式，可以在「提示词与参数」中修改各功能的提示词。

### 3. 划一句、问一句、记一笔

1. **找一句读不顺的原文。** 拖动鼠标选中文字，然后点 **「译 · 翻译」** 或 **「释 · 解释」**。
2. **就地追问。** 点 **「问 · 追问」**，试着输入「这里的 `gradient saturation` 为什么会让参数更新变慢？」
3. **记下自己的理解。** 点 **「记 · 记笔记」**，输入批注并点「保存」。以后悬停在标记上，就能看回当时写的内容。
4. **整理所有笔记。** 用 `Ctrl + L`（macOS 为 `⌘ + L`）打开右侧栏，切到「笔记」。点「定位」跳回原文，点「导出 .md」保存当前文档的笔记。

<p align="center">
  <img src="./docs/screenshots/02-selection-popover.png" alt="划词后在旁边弹出的翻译、解释、笔记和追问菜单" width="90%" />
</p>

## 📚 三种精读方法

| 遇到什么 | 怎么操作 |
| --- | --- |
| **公式、图表或扫描页不好选中** | 按住 `Alt`（macOS 为 `⌥`）拖出选区，或先点顶栏「框选识别」再拖动。选「翻译」或「解释」，也可以用「追问」写下具体问题。这些操作需要主力模型支持图像输入。 |
| **长文读到一半，想先看结构** | 打开左侧栏的「脉络」，点目录条目跳到对应章节，或点「生成脉络」让 AI 生成导读。PDF 导读取决于可索引的文字。若显示仅覆盖部分页面，以提示范围为准。 |
| **需要查术语背景或外部资料** | 在「设置 → 联网与窗口」选搜索引擎，按需填写地址或 Key，再到右侧「问答」打开「联网搜索」后提问。展开回答里的外部资料查看链接。 |

<details>
<summary>🖼️ 查看脉络、批注与日历的界面示意</summary>

| 脉络 | 原位批注 | 阅读日历 |
| --- | --- | --- |
| <img src="./docs/screenshots/06-reader-outline.png" alt="脉络与目录" width="290" /> | <img src="./docs/screenshots/03-note-hover.png" alt="悬停预览笔记" width="290" /> | <img src="./docs/screenshots/07-reader-calendar.png" alt="阅读日历" width="290" /> |

<img src="./docs/screenshots/04-workspace-light.png" alt="同时展开目录和问答的阅读工作区" width="90%" />

</details>

<a name="shortcuts"></a>

## ⌨️ 快捷键

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 导入文档 | `Ctrl + O` | `⌘ + O` |
| 展开或收起左侧栏 | `Ctrl + B` | `⌘ + B` |
| 展开或收起问答与笔记 | `Ctrl + L` | `⌘ + L` |
| 框选区域 | `Alt + 鼠标拖拽` | `⌥ + 鼠标拖拽` |
| 切换全屏 | `F11` | `⌃ + ⌘ + F` |
| 打开设置 | 顶栏齿轮 | `⌘ + ,` |
| 关闭弹层或退出框选 | `Esc` | `Esc` |

## 🧰 常见问题

- **能读，但 AI 连不上？** 回到「模型接口」核对 Base URL、Key 和模型 ID，再点「测试连接」。「获取模型」失败时，可以手动填入模型 ID 后测试。若只有框选识图失败，检查主力模型是否支持图像。
- **PDF 划不出文字？** 扫描版可能没有可选文字层。试试顶栏的「框选识别」。如果 Linux 桌面占用了 `Alt + 拖拽`，也可以从顶栏进入框选。
- **资料存在哪里，什么时候会联网？** 导入文件、笔记和阅读记录存于本机。使用 AI 时，选区、相关原文或截图等会发给你配置的模型端点，具体取决于所用功能。启用联网搜索后，搜索查询会发给配置的搜索服务。
- **如何退出或卸载 Ubuntu 版？** 关闭窗口默认退出，可在「设置 → 联网与窗口」改成最小化到托盘。卸载命令为 `sudo apt purge moonbeam`。

| 平台 | 默认数据目录 |
| --- | --- |
| Windows | `%APPDATA%\MoonBeam\` |
| macOS | `~/Library/Application Support/MoonBeam/` |
| Linux | `${XDG_CONFIG_HOME:-$HOME/.config}/MoonBeam/` |

可用环境变量 `MOONBEAM_DATA_DIR` 指定数据目录。

## 🛠️ 源码构建与发布

需要 Node.js 22 或更新版本。

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev
```

用 `npm run typecheck` 做类型检查，`npm test` 跑冒烟测试，`npm run build` 生成 `out/`。请在对应操作系统运行打包命令，产物位于 `dist/`。

| 目标平台 | 命令 |
| --- | --- |
| Windows x64 | `npm run build:win` |
| macOS Apple 芯片 | `npm run build:mac:apple` |
| macOS Intel | `npm run build:mac:intel` |
| Ubuntu amd64 | `npm run build:linux` |

<details>
<summary>查看 CI 与发布流程</summary>

推送到 `dev`、`main` 或 `fix/**`，或向 `dev` 和 `main` 提交 PR，会运行四套平台构建。产物可在对应 Actions 运行的 **Artifacts** 中下载。非发布构建的安装包文件名带有 12 位提交 SHA。

发布时同步更新 `package.json` 和 `package-lock.json` 的版本，在 `main` 上推送匹配的 `v` Tag，例如 `v1.0.4`。四套构建通过且六个安装包齐全后，Actions 会发布 GitHub Release。

</details>

项目声明使用 MIT 许可。开发过程使用了 AI 辅助，包括架构、界面实现和双语文档。
