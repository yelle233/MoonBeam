<div align="center">
  <img src="./resources/icon.png" width="84" alt="MoonBeam icon" />
  <h1>MoonBeam (月光)</h1>
  <p><strong>A desktop reader for papers and long documents. Translate a passage, ask about a figure, and leave notes beside the text.</strong></p>
  <p>Read PDF · Markdown · Word (.docx) · TXT</p>
  <p>
    <a href="https://github.com/yelle233/MoonBeam/releases"><strong>⬇️ Download MoonBeam</strong></a> ·
    <a href="#quick-start">🚀 Quick start</a> ·
    <a href="#shortcuts">⌨️ Shortcuts</a> ·
    <a href="./README.zh-CN.md">简体中文</a>
  </p>
</div>

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" alt="MoonBeam's warm-paper reader with both side panels closed" width="95%" /><br />
  <sub>Keep the page in view and open the outline, chat, or notes when you need them.</sub>
</p>

## ✨ What you can do while reading

- **Ask about a passage in place.** Select a term or paragraph to translate it, get an explanation, or ask a follow-up. Use the right-hand Q&A panel to continue the conversation with document context and optional web search.
- **Ask about an equation or figure.** Capture the part of the page you want help with and send it to a model that accepts images. This also works for scanned pages where text selection may be unavailable.
- **Keep notes tied to the text.** Highlight or underline a passage, hover to read your note, jump back to the source from the notes list, or export your notes as Markdown.
- **Read long documents across sessions.** Find documents in the bookshelf and favorites, navigate by the outline or AI reading guide, and revisit your history in the reading calendar. The reader supports warm-paper and dark themes, Markdown math, and continuous or single-page PDF layouts.

<a name="quick-start"></a>

## 🚀 Quick start

### 1. Install MoonBeam and open a document

Choose the package for your platform. [Open GitHub Releases](https://github.com/yelle233/MoonBeam/releases)

| Platform | Package | Installation |
| --- | --- | --- |
| Windows 10/11 x64 | Filename ending in `windows-x64.exe` | Double-click it and follow the installer. |
| macOS Apple silicon | `macos-arm64.dmg` or `.zip` | Open the DMG and drag MoonBeam to Applications, or unzip the archive and move the app to Applications. |
| macOS Intel | `macos-x64.dmg` or `.zip` | Follow the same steps. Check your chip or processor in About This Mac. |
| Ubuntu 22.04 / 24.04 / 26.04, `amd64` | Filename ending in `linux-amd64.deb` | From your download folder, run `sudo apt install ./<filename>.deb` with the actual filename. |

Drag a file onto the bookshelf or click **Import Document (导入文档)**. To try the app without your own file, choose **Read Sample (阅读示例)** from the empty bookshelf. **Reading, taking manual notes, and exporting notes are available before you set up a model.**

### 2. Connect your own AI model

Open **Settings (设置) → Model API (模型接口)**. Choose a provider preset or add a custom provider. Have your provider's OpenAI-compatible endpoint and model ID ready, along with an API key if required.

| Field | What to enter |
| --- | --- |
| **Base URL** | Your provider's compatible API root. Keep any required path, such as `/v1`. |
| **API Key** | Your provider's key. For Ollama or LM Studio running on your computer, use its local preset and start the model server first. These local presets work without a key when pointed at your own computer. |
| **Primary model (主力模型)** | The model ID for Q&A, explanations, and reading guides. Choose a model that accepts images if you plan to ask about screenshots. |
| **Fast model (快速模型)** | The model for quick actions such as translating selected text. You can enter the same ID in both fields if you use one model. |

Click **Fetch Models (获取模型)** to load the provider's model list, or enter the ID directly. Click **Test Connection (测试连接)**, then **Save Settings (保存设置)** once the test succeeds. Saving also sets the selected provider as the active one.

<p align="center">
  <img src="./docs/screenshots/05-settings.png" alt="Example of the provider and model settings" width="85%" />
</p>

For further customization, open **Prompts & Parameters (提示词与参数)** to edit the prompts used by the AI features.

### 3. Translate a line, ask a follow-up, and leave a note

1. **Start with a line you find tricky.** Select the text and click **Translate (译)** or **Explain (释)**.
2. **Ask a follow-up next to the passage.** Click **Ask (问)** and try “Why does `gradient saturation` slow down parameter updates here?”
3. **Write down what you learned.** Click **Note (记)**, add a comment, and click **Save (保存)**. Hover over the mark later to read it again.
4. **Review and export your notes.** Press `Ctrl + L` (`⌘ + L` on macOS) and switch to **Notes (笔记)**. Use **Locate (定位)** to jump back to the passage or **Export .md (导出 .md)** to save the current document's notes.

<p align="center">
  <img src="./docs/screenshots/02-selection-popover.png" alt="The selection menu with Translate, Explain, Note, and Ask actions" width="90%" />
</p>

## 📚 Three ways to read more closely

| When you need to… | What to do |
| --- | --- |
| **Read a figure, equation, or scanned page** | Hold `Alt` (`⌥` on macOS) and drag over the area, or click **Capture Region (框选识别)** in the top bar and drag. Choose **Translate** or **Explain**, or use **Ask** for a specific question. These actions require a primary model that accepts images. |
| **Get your bearings in a long document** | Open **Outline (脉络)** on the left. Click a heading to jump to it or choose **Generate Guide (生成脉络)** for an AI reading guide. PDF guides depend on indexable text. Check the coverage note if the guide uses only some pages. |
| **Look up background or external sources** | Choose a search provider under **Settings → Web & Window (联网与窗口)** and enter its endpoint or key if needed. Open **Q&A (问答)** and toggle **Web Search (联网搜索)** before asking, then expand the sources in the answer to see their links. |

<details>
<summary>🖼️ See the outline, anchored notes, and reading calendar</summary>

| Outline | Anchored note | Reading calendar |
| --- | --- | --- |
| <img src="./docs/screenshots/06-reader-outline.png" alt="Document outline and headings" width="290" /> | <img src="./docs/screenshots/03-note-hover.png" alt="Note preview shown on hover" width="290" /> | <img src="./docs/screenshots/07-reader-calendar.png" alt="Reading calendar" width="290" /> |

<img src="./docs/screenshots/04-workspace-light.png" alt="Reading workspace with the outline and Q&A panels open" width="90%" />

</details>

<a name="shortcuts"></a>

## ⌨️ Shortcuts

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| Import a document | `Ctrl + O` | `⌘ + O` |
| Toggle the left panel | `Ctrl + B` | `⌘ + B` |
| Toggle Q&A and notes | `Ctrl + L` | `⌘ + L` |
| Capture a region | `Alt + mouse drag` | `⌥ + mouse drag` |
| Toggle full screen | `F11` | `⌃ + ⌘ + F` |
| Open settings | Gear icon in the top bar | `⌘ + ,` |
| Dismiss a popover or exit capture mode | `Esc` | `Esc` |

## 🧰 FAQ

- **The reader works, but AI won't connect.** Check the Base URL, key, and model ID in **Model API**, then click **Test Connection**. If **Fetch Models** fails, enter the ID manually and test it. If only image requests fail, check whether the primary model accepts images.
- **I can't select text in my PDF.** A scanned PDF may have no selectable text layer. Try **Capture Region** in the top bar. This also works if your Linux desktop intercepts `Alt + drag`.
- **Where is my data stored, and when does MoonBeam go online?** Imported files, notes, and reading history are stored on your device. AI features send the relevant selection, source text, or screenshot to the model endpoint you set up, depending on the action. Web search sends queries to the configured search service when enabled.
- **How do I quit or uninstall on Ubuntu?** Closing the window quits by default. To switch to minimizing to the tray, open **Settings → Web & Window**. To uninstall, run `sudo apt purge moonbeam`.

| Platform | Default data directory |
| --- | --- |
| Windows | `%APPDATA%\MoonBeam\` |
| macOS | `~/Library/Application Support/MoonBeam/` |
| Linux | `${XDG_CONFIG_HOME:-$HOME/.config}/MoonBeam/` |

Set the `MOONBEAM_DATA_DIR` environment variable to use a different directory.

## 🛠️ Build from source and release

Use Node.js 22 or newer.

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev
```

Run `npm run typecheck` for TypeScript checks, `npm test` for smoke tests, and `npm run build` to bundle into `out/`. Run the packaging command on the corresponding operating system. Packages are written to `dist/`.

| Target | Command |
| --- | --- |
| Windows x64 | `npm run build:win` |
| macOS Apple silicon | `npm run build:mac:apple` |
| macOS Intel | `npm run build:mac:intel` |
| Ubuntu amd64 | `npm run build:linux` |

<details>
<summary>See the CI and release workflow</summary>

Pushes to `dev`, `main`, or `fix/**` and pull requests targeting `dev` or `main` run all four platform builds. Download packages from the workflow run's **Artifacts**. Non-release package names include the first 12 characters of the commit SHA.

To release, update the version in both `package.json` and `package-lock.json` and push the matching `v` tag on `main`, for example `v1.0.4`. Actions publishes a GitHub Release after all four builds pass and all six packages are present.

</details>

The project declares an MIT license. AI assisted with development, including architecture, UI implementation, and bilingual documentation.
