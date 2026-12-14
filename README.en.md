<div align="center">

<img src="./resources/icon.png" width="84" alt="MoonBeam Logo" />

<h1>MoonBeam</h1>

**A local-first, paper-first cross-platform AI study workspace (Desktop & Android).**

[简体中文](./README.md) · English

<p><a href="https://github.com/yelle233/MoonBeam/releases"><img src="https://img.shields.io/github/v/release/yelle233/MoonBeam?color=2f5e4e&amp;style=flat-square" alt="Latest Release" /></a> <a href="https://github.com/yelle233/MoonBeam/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/yelle233/MoonBeam/build.yml?branch=main&amp;label=build&amp;style=flat-square" alt="Build Status" /></a> <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-2f5e4e?style=flat-square" alt="Supported Platforms" /> <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square" alt="Electron 35" /> <img src="https://img.shields.io/badge/React-19-20232A?style=flat-square" alt="React 19" /> <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2f5e4e?style=flat-square" alt="MIT License" /></a> <a href="#star-history"><img src="https://img.shields.io/github/stars/yelle233/MoonBeam?color=2f5e4e&amp;style=flat-square" alt="GitHub Stars" /></a></p>

<br />

<img src="./docs/readme/hero-en.svg" width="100%" alt="MoonBeam in-place reading flow animation: select gradient saturation, popover opens in place, Explain streams inline, save to notes keeps amber highlight, Esc returns to clean paper" />

<sub>Illustrative animation. MoonBeam's interface is currently Chinese-only; labels are translated here for readability.</sub>

<br /><br />

<p><a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-windows-en.svg" height="56" alt="Download MoonBeam for Windows: x64 Installer" /></a>&nbsp;&nbsp;<a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-macos-en.svg" height="56" alt="Download MoonBeam for macOS: Apple Silicon and Intel" /></a>&nbsp;&nbsp;<a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-linux-en.svg" height="56" alt="Download MoonBeam for Linux: Ubuntu amd64 DEB" /></a>&nbsp;&nbsp;<a href="https://github.com/yelle233/MoonBeam/releases/latest"><img src="./docs/readme/download-android-en.svg" height="56" alt="Download MoonBeam for Android: Android 8.0+ APK" /></a></p>

<br />

[Docs](https://moonbeamapp.app/) · [Plugins](https://github.com/yelle233/MoonBeam-Plugins) · [Contributors](#contributors)

</div>

<br />

**MoonBeam (月光)** is built for deep reading of papers, technical docs, and ebooks — keeping a calm paper sheet front and center while surfacing in-place AI lookup, region capture, and anchored notes only when needed.

| Paper-First, Formats & DocSites | In-Place AI, Dismissed on Esc | Local-First & Extensible |
| --- | --- | --- |
| Read **PDF, Markdown, DOCX, TXT, EPUB**, and **Sphinx DocSites** (desktop) with KaTeX, Mermaid, and Callouts. | Select to translate/explain/note/ask, <kbd>Alt</kbd>+drag to capture, <kbd>Esc</kbd> to clear. | Stored locally in SQLite with BYOK / local Ollama support and community plugins (Plugin SDK v2). |

---

<a name="in-place"></a>

## Point-and-Ask

Select any term or paragraph to translate, explain, annotate, or ask follow-ups right beside the text:

<p align="center">
  <img src="./docs/screenshots/05-selection-popover.png" width="84%" alt="MoonBeam in-place selection popover with Translate, Explain, Note, Ask tabs, streamed KaTeX explanation, and 8-color highlight toolbar" />
</p>

| `译` / `释` / `记` / `问` | Three-Role Model Routing |
| --- | --- |
| Stream Markdown & KaTeX inline, save to notes, or ask follow-ups in place. | **Fast** for translation, **Primary** for explanations & chat, optional **Vision** for captures. |
| **Inline Multi-Turn Follow-Ups** | **Dismiss on Esc** |
| Local-index-backed follow-ups inside the popover, or hand off to the side Q&A drawer. | Find bar, popover, hover card, and capture mode clear cleanly on <kbd>Esc</kbd>. |

---

<a name="highlights"></a>

## Highlights

### Region Vision Capture
<p align="center">
  <img src="./docs/screenshots/10-region-capture.png" width="84%" alt="MoonBeam PDF region vision capture screenshot" />
  <br />
  <sub>Hold <kbd>Alt</kbd> (<kbd>⌥</kbd> on macOS) and drag across any format — including scanned PDFs — to send equations or figures to your vision model or save as notes.</sub>
</p>

### Anchored Notes & Hover Cards
<p align="center">
  <img src="./docs/screenshots/06-note-hover.png" width="84%" alt="MoonBeam anchored note hover card screenshot" />
  <br />
  <sub>8 colors in highlight or underline style, hover cards with KaTeX preview & inline edit, flash jump-back across sections/pages, and <code>.md</code> export with images.</sub>
</p>

### Multi-Session Q&A & Web Search
<p align="center">
  <img src="./docs/readme/chat-en.svg" width="100%" alt="MoonBeam multi-session Q&A and web search animation" />
  <br />
  <sub>Independent persistent sessions per document, DocSite Q&amp;A that stays continuous across pages with clickable cross-page citations, auto context with prefix replay, 7 web search providers, and a floatable right drawer.</sub>
</p>

### Paper Tints & Independent Typography
<p align="center">
  <img src="./docs/readme/themes-en.svg" width="100%" alt="MoonBeam paper tints, accent colors, dark mode, and typography animation" />
  <br />
  <sub>Synced Light/Dark themes (including Mermaid), 5 paper tints, 7 accent presets + picker, independent UI scaling (50%–200%), and anchored zoom.</sub>
</p>

---

<a name="features"></a>

## Features

| Area | Capabilities |
| --- | --- |
| **Reading Engine** | Unified `.pdf` / `.md` / `.docx` / `.txt` / `.epub` library; built-in EPUB cover/image/TOC parser; 8-encoding auto-detection; KaTeX, Mermaid, Callouts, CJK bold fix, local image & `.md` link bundling; long-doc virtualization, scroll & horizontal page-turning across formats; <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>F</kbd> find and anchored zoom; desktop **Sphinx DocSites** with URL import, atomic incremental resync, nested site tree, CJK-bigram FTS5 site-wide search, and lazy/full offline asset caching (extensible to other frameworks via plugins). |
| **AI Assistant** | Selection popover, all-format region capture, multi-session Q&A, **cross-page DocSite Q&A** (continuous across page switches with clickable `[原文 N]` cross-page citations), 7 web search engines (DuckDuckGo / Baidu / Custom AI / Tavily / Serper / Bocha / SearXNG), 12 built-in OpenAI-compatible providers + custom gateways + keyless local Ollama / LM Studio, primary/fast/vision routing, **Prompt Cache** prefix-reuse optimization, and 5 customizable prompts. |
| **Notes & Bookshelf** | 8-color highlight/underline notes, hover editing, jump-back flashing, `.md` export with assets; hardcover bookshelf (custom covers, rename, filter/sort, recursive folder import, **paste-link DocSite import** with progress/cancel/resync/offline image cache), nested outline tree, AI reading guide, and monthly Reading Calendar. |
| **Appearance** | Synced Light/Dark themes, 5 paper tints, 7 accents + color picker, local font picker, independent UI scale, resizable drawers, floating right drawer, and unified custom dropdowns. |
| **Plugins & Updates** | Community Marketplace (with jsDelivr/offline fallback), direct GitHub & local `.zip` install, Plugin SDK v2 (13 fine-grained permissions covering read-only library access, note writes, reader navigation & events, streaming/vision AI, CORS-free network proxy, and desktop `sites:profile` DocSite adapter extension), plugin settings dialogs ([Tutorial](./docs/plugins/TUTORIAL.md) · [SDK](./docs/plugins/SDK_REFERENCE.md)); silent startup update checks with in-app auto-download, SHA-256 verification, and one-click install on all five platforms, with OS proxy support for all remote requests. |

---

<a name="tour"></a>

## Interface Tour

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" width="94%" alt="MoonBeam warm-paper reader" />
  <br />
  <sub><strong>Warm-Paper Sheet</strong> — Callouts, KaTeX math, CJK typography, anchored highlights, and Mermaid diagrams.</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/02-bookshelf.png" width="94%" alt="MoonBeam five-format bookshelf" />
  <br />
  <sub><strong>Bookshelf</strong> — Continue Reading banner, EPUB/PDF covers, five formats, and Reading Calendar entry.</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/09-epub-reader.png" width="94%" alt="MoonBeam native EPUB reader and TOC" />
  <br />
  <sub><strong>Native EPUB Reader</strong> — extracted embedded figures and multi-level chapter TOC.</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/03-workspace-light.png" width="94%" alt="MoonBeam light workspace" />
  <br />
  <sub><strong>Light Workspace</strong> — library drawer, prose, multi-session web-searched Q&amp;A, and outline tree.</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/04-workspace-dark.png" width="94%" alt="MoonBeam dark workspace and reading calendar" />
  <br />
  <sub><strong>Dark Workspace &amp; Calendar</strong> — synced dark ink theme with Mermaid and daily reading history.</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/07-settings.png" width="100%" alt="MoonBeam model provider settings" /><br />
      <sub><strong>Model Settings</strong> — 12 built-in providers, custom endpoints, and dedicated vision routing.</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/08-plugins.png" width="100%" alt="MoonBeam community plugin marketplace" /><br />
      <sub><strong>Plugin Marketplace</strong> — filters, permission declarations, and <code>owner/repo</code> install.</sub>
    </td>
  </tr>
</table>

---

<a name="quick-start"></a>

## Quick Start

1. **Install** from [GitHub Releases](https://github.com/yelle233/MoonBeam/releases/latest):
   - **Windows (x64)**: `MoonBeam-*-windows-x64.exe`
   - **macOS (Apple / Intel)**: `MoonBeam-*-macos-arm64.dmg` / `x64.dmg` (or `.zip`)
   - **Ubuntu 22.04 / 24.04 / 26.04 (`amd64`)**: `sudo apt install ./MoonBeam-*-linux-amd64.deb`
   - **Android 8.0+**: `MoonBeam-*-android.apk` (sideload APK; supports importing documents via OS share sheet)
2. **Import**: drag `.pdf` / `.md` / `.docx` / `.txt` / `.epub` files or folders into the window, or open the built-in sample (`阅读示例`). Desktop users can also click `+` → **Paste Link…** (`粘贴链接…`) to import online Sphinx DocSites.
3. **Connect AI (optional)**: open **Settings (`设置`) → Model API (`模型接口`)**, choose a provider (or `+ 新增服务商`), enter Base URL & Key *(loopback Ollama / LM Studio need no key)*, fetch models, test, and save. Offline reading, notes, find, and export require no AI setup.

---

<a name="shortcuts"></a>

## Shortcuts

| Action | Windows / Linux | macOS |
| :--- | :--- | :--- |
| Import document | <kbd>Ctrl</kbd>+<kbd>O</kbd> | <kbd>⌘</kbd>+<kbd>O</kbd> |
| Toggle left / right drawer | <kbd>Ctrl</kbd>+<kbd>B</kbd> / <kbd>Ctrl</kbd>+<kbd>L</kbd> | <kbd>⌘</kbd>+<kbd>B</kbd> / <kbd>⌘</kbd>+<kbd>L</kbd> |
| Find in document (<kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd>) | <kbd>Ctrl</kbd>+<kbd>F</kbd> | <kbd>⌘</kbd>+<kbd>F</kbd> |
| Anchored zoom / Region capture | <kbd>Ctrl</kbd>+Wheel / <kbd>Alt</kbd>+Drag | <kbd>⌘</kbd>+Wheel / <kbd>⌥</kbd>+Drag |
| PDF pan / Single-page turn | <kbd>Space</kbd>+Drag / <kbd>←</kbd> <kbd>→</kbd> | <kbd>Space</kbd>+Drag / <kbd>←</kbd> <kbd>→</kbd> |
| Save note / Fullscreen / Dismiss | <kbd>Ctrl</kbd>+<kbd>Enter</kbd> / <kbd>F11</kbd> / <kbd>Esc</kbd> | <kbd>⌘</kbd>+<kbd>Enter</kbd> / <kbd>⌃⌘F</kbd> / <kbd>Esc</kbd> |

---

## Privacy & Local Data

| Windows | macOS | Linux | Android |
| :--- | :--- | :--- | :--- |
| `%APPDATA%\MoonBeam\` | `~/Library/Application Support/MoonBeam/` | `${XDG_CONFIG_HOME:-$HOME/.config}/MoonBeam/` | App-private storage |

- All files, indexes, notes, chats, and reading logs stay local (on desktop, override via `MOONBEAM_DATA_DIR`; layout and per-doc encoding live in `localStorage`).
- No accounts or telemetry; API keys stay local (encrypted via Electron `safeStorage` on desktop when available, or app-private storage on Android).
- Desktop outbound requests honor OS proxy via Electron `net` (loopback bypasses proxy) and happen only for: AI calls/tests, optional Web Search (doc title + question), default startup GitHub update checks & in-app update downloads (toggleable) and About contributors fetch, importing/syncing online DocSites and their image caches (with same-origin and private-network SSRF guards), and marketplace/plugin actions.

---

<a name="architecture"></a>
<a name="development"></a>

## Development & Tech Stack

Built with **Electron 35 + React 19 + TypeScript + Vite 6 + Node `node:sqlite`** (Desktop) and **Kotlin + Android WebView + Gradle** (Android), rendering with `pdfjs-dist`, `marked`, `katex`, `mermaid`, `mammoth`, and `linkedom`. Recommended: **Node.js 22**.

```bash
git clone https://github.com/yelle233/MoonBeam.git && cd MoonBeam
npm ci && npm run dev
```

```bash
npm run typecheck && npm test   # Typecheck (incl. mobile) + automated tests
npm run build:win               # or build:mac:apple / build:mac:intel / build:linux / build:android
```

<details>
<summary><strong>Project Structure &amp; CI Release Pipeline</strong></summary>

```text
MoonBeam/
├── src/main/           # Desktop main process: SQLite/FTS5, EPUB parser, IPC, LLM gateway, search, DocSite engine (sites/), updater & in-app install, proxy, plugins
├── src/preload/        # Context-isolated window.api bridge
├── src/shared/         # Shared desktop & mobile types, 12 providers, appearance tokens, 8 highlights, text encoding, plugin permissions
├── src/renderer/src/   # Desktop UI components + reader/virtualizer/zoom/find/plugin engines
├── src/mobile/         # Android mobile React UI and native bridge layer
├── android/            # Kotlin Android shell, SQLite storage, AI gateway, plugin manager & Gradle project
├── examples/           # Official example plugin (reading-companion-plugin)
├── tests/              # Automated smoke, regression & DocSite tests (smoke.mjs, docsite.test.mjs)
└── .github/workflows/  # 5-platform builds (Win/macOS×2/Linux/Android), Ubuntu container checks, APK verification & tag release (7 installers + latest.json)
```

</details>

---

## FAQ

- **Text Q&A works, but region capture fails?** — Set a multimodal model under **Settings → Model API → Vision (`视觉模型`)** without changing your primary model.
- **Cannot select text in a scanned PDF?** — Hold <kbd>Alt</kbd> (<kbd>⌥</kbd> on macOS) and drag, or click **Capture (`框选识别`)** in the top bar.
- **Linux close behavior & uninstall?** — Closing quits by default (switchable to tray in Settings); `sudo apt purge moonbeam` preserves your personal library.

---

<a name="contributors"></a>

## Contributors

[Issues](https://github.com/yelle233/MoonBeam/issues) and PRs are welcome (please run `npm run typecheck && npm test` first).

<a href="https://github.com/yelle233/MoonBeam/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=yelle233/MoonBeam" alt="MoonBeam Contributors" />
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

## Acknowledgements

Built with [Electron](https://www.electronjs.org/), [electron-vite](https://electron-vite.org/), [React](https://react.dev/), [PDF.js](https://mozilla.github.io/pdf.js/), [marked](https://marked.js.org/), [KaTeX](https://katex.org/), [Mermaid](https://mermaid.js.org/), [mammoth.js](https://github.com/mwilliamson/mammoth.js), [linkedom](https://github.com/WebReflection/linkedom), and [Lucide](https://lucide.dev/).

Also thanks to the [LINUX DO](https://linux.do) community for discussions and feedback.

---

## License

Licensed under the [MIT License](./LICENSE).

<sub>Transparency note: Portions of MoonBeam's architecture, UI implementation, and bilingual documentation were developed with AI assistance.</sub>
