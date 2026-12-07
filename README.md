<div align="center">
  <img src="./resources/icon.png" width="88" alt="MoonBeam Logo" />
  <h1>MoonBeam</h1>
  <p><strong>A local-first, paper-first AI study reader for research papers, technical docs, and long-form reading.</strong></p>
  <p>Point-and-ask in place · Capture equations &amp; figures · Keep notes anchored to the text · Dismiss without friction</p>

  <p>
    <a href="https://github.com/yelle233/MoonBeam/releases">
      <img src="https://img.shields.io/github/v/release/yelle233/MoonBeam?color=2f5e4e&amp;style=flat-square" alt="Latest Release" />
    </a>
    <a href="https://github.com/yelle233/MoonBeam/actions/workflows/build.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/yelle233/MoonBeam/build.yml?branch=main&amp;label=build&amp;style=flat-square" alt="Build Status" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Ubuntu-2f5e4e?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square" alt="Electron 35" />
    <img src="https://img.shields.io/badge/React-19-20232A?style=flat-square" alt="React 19" />
    <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="https://moonbeamapp.app/"><strong>Website &amp; Docs</strong></a> ·
    <a href="https://github.com/yelle233/MoonBeam/releases"><strong>Download</strong></a> ·
    <a href="https://github.com/yelle233/MoonBeam-Plugins"><strong>Plugin Registry</strong></a> ·
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#shortcuts">Shortcuts</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#development">Development</a> ·
    <a href="./README.zh-CN.md"><strong>简体中文</strong></a>
  </p>
</div>

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" alt="MoonBeam warm-paper reader showing Callouts, KaTeX formulas, CJK typography, highlights, and Mermaid diagrams" width="96%" />
  <br />
  <sub><strong>Paper-first, tools-hidden reading</strong> — rich Markdown with KaTeX, Mermaid diagrams, Callouts, and anchored highlights on a calm warm-paper sheet.</sub>
</p>

---

## Overview

Reading papers, specs, and textbooks breaks down in small moments: an unfamiliar term, a dense equation, a diagram that cannot be copied, or a note detached from its source paragraph. Switching between a PDF viewer, translator, browser, AI chat, and note app repeatedly disrupts focus.

**MoonBeam (月光)** brings **multi-format reading, in-place AI lookup, multimodal region capture, multi-session document Q&A, anchored annotations, and reading history** into a single local-first desktop workspace — built with Electron, React, and SQLite FTS5, with no cloud lock-in and full BYOK (Bring Your Own Key) / local model support.

---

<a name="features"></a>

## Features

### Reading & Document Engine
- **Unified Multi-Format Support** — Read `.pdf`, `.md` / `.markdown`, `.docx`, and `.txt` in one library.
- **Rich Markdown Rendering** — Built-in **KaTeX** inline & block math, **Mermaid** diagrams (auto-themed for Light/Dark), Obsidian-style **Callouts** (`[!note]`, `[!tip]`, `[!example]-/+`, etc.), **CJK bold boundary parsing**, local image bundling on import, and clickable `[[#Heading]]` / `#anchor` internal jumps.
- **High-Performance Long Documents** — Viewport virtualization for large Markdown/DOCX/TXT documents; off-screen canvas recycling, continuous & single-page modes, fit-width scaling, smooth horizontal panning, and incremental FTS5 indexing for large PDFs.
- **Calm, Customizable Typography** — Synchronized Light Warm-Paper and Dark Ink themes, 5 paper tints, custom accent colors, system/custom fonts, and adjustable paper width & margins.

### In-Place AI & Multimodal Tutoring
- **Zero-Friction Selection Popover** — Select any term or paragraph for instant **Translate (`译`)**, **Explain (`释`)**, **Annotate (`记`)**, or **Inline Follow-up (`问`)** right beside the text.
- **Region Vision Capture (`Alt + Drag`)** — Drag over any equation, chart, table, or scanned PDF area to capture and send directly to a vision-capable model.
- **Multi-Session Document Q&A** — Independent persistent chat sessions per document with prompt-cache-friendly context budgeting, incremental PDF retrieval, optional **Web Search** (DuckDuckGo, Baidu, Tavily, Serper, Bocha, SearXNG, or custom AI search), and one-click provider switching.
- **Dual-Model Routing & 12+ Providers** — Route lightweight translations to a fast model and deep reasoning/vision to your primary model across OpenAI, DeepSeek, Gemini, Claude, Qwen, GLM, Kimi, SiliconFlow, Volcengine, OpenRouter, Groq, custom gateways, and keyless local **Ollama / LM Studio**.

### Knowledge Loop & Organization
- **Bidirectional Anchored Notes** — 8 highlight colors, highlight or underline styles, instant hover preview cards, jump-back-to-source flashing (even across virtualized sections), and one-click Markdown export with image assets.
- **Bookshelf, Outline & Reading Calendar** — Hardcover bookshelf with custom covers, favorites, search, filtering/sorting; collapsible nested outline tree + AI full-document reading guides; local Reading Calendar tracking daily reading time across documents.
- **Open Plugin Ecosystem & Community Registry** — Install `.zip` plugin packages locally, install directly from any `owner/repo` GitHub URL, or browse the independent [MoonBeam-Plugins](https://github.com/yelle233/MoonBeam-Plugins) registry (Issue-driven auto-PR validation, 6-hour metadata/Release `.zip` sync, and built-in jsDelivr fallback). See the [Plugin Tutorial](./docs/plugins/TUTORIAL.md) and [Documentation Site](https://moonbeamapp.app/).
- **Local-First Privacy** — All documents, FTS5 indexes, notes, sessions, and reading logs live locally in SQLite. API keys are encrypted with OS-native credential storage (`safeStorage`).

---

## Interface Tour

### Bookshelf & Library Management
<p align="center">
  <img src="./docs/screenshots/02-bookshelf.png" alt="MoonBeam Bookshelf with continue reading banner, hardcover cards, favorites, and progress" width="94%" />
  <br />
  <sub>Resume your last read in one click, customize book covers, filter by format, and track reading progress across PDF, Markdown, Word, and TXT.</sub>
</p>

### In-Place Selection Popover & Anchored Note Cards
<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/05-selection-popover.png" alt="Selection Popover with Translate, Explain, Note, and Ask" width="100%" /><br />
      <sub><strong>In-place micro-popover</strong> — translate, explain, annotate, or ask follow-ups without leaving the paragraph.</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/06-note-hover.png" alt="Anchored Note Hover Card" width="100%" /><br />
      <sub><strong>Hover note card</strong> — preview Markdown &amp; math notes, switch 8 colors or underline style, and jump back anytime.</sub>
    </td>
  </tr>
</table>

### Full Study Workspace — Light & Dark Themes
<p align="center">
  <img src="./docs/screenshots/03-workspace-light.png" alt="MoonBeam Light Workspace with Library, Reader, Multi-Session Q&A, and Outline" width="94%" />
  <br />
  <sub><strong>Light Warm-Paper Workspace</strong> — resizable library drawer, multi-session AI Q&amp;A with web sources &amp; KaTeX rendering, and docked nested outline tree.</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/04-workspace-dark.png" alt="MoonBeam Dark Ink Workspace with Mermaid diagram and Reading Calendar" width="94%" />
  <br />
  <sub><strong>Dark Ink Workspace &amp; Reading Calendar</strong> — synchronized dark theme across paper, Mermaid diagrams, and daily reading history dock.</sub>
</p>

### Multi-Provider Model Settings
<p align="center">
  <img src="./docs/screenshots/07-settings.png" alt="MoonBeam Settings modal with independent provider profiles, Fetch Models, and Test Connection" width="88%" />
  <br />
  <sub><strong>Independent Model Providers</strong> — per-provider OS-encrypted API keys, one-click model discovery, connection testing, custom prompts, and keyless local Ollama/LM Studio.</sub>
</p>

---

<a name="quick-start"></a>

## Quick Start

### 1. Download & Install

Grab the installer for your platform from [GitHub Releases](https://github.com/yelle233/MoonBeam/releases):

| Platform | Artifact | Installation |
| :--- | :--- | :--- |
| **Windows 10/11 (x64)** | `MoonBeam-1.0.6-windows-x64.exe` | Run the NSIS installer and follow the wizard. |
| **macOS Apple Silicon** | `MoonBeam-1.0.6-macos-arm64.dmg` / `.zip` | Open the DMG (or extract ZIP) and move `MoonBeam.app` to `Applications`. |
| **macOS Intel (x64)** | `MoonBeam-1.0.6-macos-x64.dmg` / `.zip` | Open the DMG (or extract ZIP) and move `MoonBeam.app` to `Applications`. |
| **Ubuntu 22.04 / 24.04 / 26.04 (`amd64`)** | `MoonBeam-1.0.6-linux-amd64.deb` | Run `sudo apt install ./MoonBeam-1.0.6-linux-amd64.deb` in your download directory. |

> Reading, highlighting, manual note-taking, outline navigation, and Markdown export work completely offline without configuring an AI model.

### 2. Import a Document
- Drag and drop `.pdf`, `.md`, `.docx`, or `.txt` files onto the window, click **Import (`导入文档`)**, or open the built-in sample guide from an empty bookshelf.

### 3. Connect Your AI Model (Optional)
1. Open **Settings (`设置`) → Model API (`模型接口`)**.
2. Pick a built-in provider (or click **+ Add Provider**) and enter your **Base URL** and **API Key** *(local loopback `Ollama` / `LM Studio` require no key)*.
3. Click **Fetch Models (`获取模型`)** or enter your **Primary Model** and **Fast Model** IDs, click **Test Connection (`测试连接`)**, then **Save (`保存设置`)**.

---

<a name="shortcuts"></a>

## Keyboard Shortcuts

| Action | Windows / Linux | macOS |
| :--- | :--- | :--- |
| Import document | `Ctrl + O` | `⌘ + O` |
| Toggle left library drawer | `Ctrl + B` | `⌘ + B` |
| Toggle right Q&A & notes drawer | `Ctrl + L` | `⌘ + L` |
| Zoom reader viewport | `Ctrl + Mouse Wheel` | `⌘ + Mouse Wheel` |
| Capture region for vision AI | `Alt + Mouse Drag` | `⌥ + Mouse Drag` |
| Pan zoomed PDF | `Space + Drag` / `Middle Drag` / `Shift + Wheel` | `Space + Drag` / `Middle Drag` / `Shift + Wheel` |
| Toggle full screen | `F11` | `⌃ + ⌘ + F` |
| Open settings | Top bar gear icon | `⌘ + ,` |
| Dismiss popover / exit capture | `Esc` | `Esc` |

---

<a name="architecture"></a>

## Tech Stack & Architecture

| Layer | Technologies |
| :--- | :--- |
| **Desktop Runtime** | Electron 35, electron-vite 3, electron-builder |
| **Frontend & Rendering** | React 19, TypeScript, Vite 6, `pdfjs-dist`, `marked`, `katex`, `mermaid`, `mammoth`, `lucide-react` |
| **Local Storage & Search** | Node built-in `node:sqlite` (WAL + FTS5 full-text search & CJK bigram scoring), Electron `safeStorage` |

```text
MoonBeam/
├── src/
│   ├── main/           # Electron main process: SQLite DB, IPC, LLM streaming, web search, settings, asset bundling
│   ├── preload/        # Context-isolated window.api bridge
│   ├── shared/         # Shared TypeScript types, model providers, appearance tokens, prompts, highlight colors
│   └── renderer/src/
│       ├── components/ # Bookshelf, FlowReader, PdfReader, RightDrawer, SelectionPopover, ReaderDock, SettingsModal
│       ├── engine/     # docParser, flowVirtualizer, mermaidRenderer, anchorUtils, prompts, readingClock
│       └── styles/     # Theme tokens, warm-paper typography, PDF, bookshelf, and global styles
├── tests/              # Automated Node smoke & regression test suite (41 tests)
├── scripts/            # Icon generation, Linux AppArmor scripts, CI package validation
└── .github/workflows/  # 4-platform CI build, parallel Ubuntu .deb verification, and tag release pipeline
```

---

## Privacy & Local Data

All imported documents, notes, chat sessions, FTS5 indexes, and reading history are stored exclusively on your machine:

| Platform | Default Data Directory |
| :--- | :--- |
| **Windows** | `%APPDATA%\MoonBeam\` |
| **macOS** | `~/Library/Application Support/MoonBeam/` |
| **Linux** | `${XDG_CONFIG_HOME:-$HOME/.config}/MoonBeam/` |

- Override the location at any time via the `MOONBEAM_DATA_DIR` environment variable.
- Importing or syncing a documentation site fetches content within its selected scope. Self-hosted sites can be imported by private IPv4 or IPv6 ULA address. If a system HTTP(S) proxy uses Fake-IP DNS, MoonBeam queries Google Public DNS through the proxy for the site hostname, not the page path or its contents.
- AI actions send the relevant context/selection/screenshot to your configured endpoint; **Web Search** sends the query to your chosen search provider.

---

<a name="development"></a>

## Development & Building

Requires **Node.js 22+**.

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev
```

### Verification & Platform Packaging

```bash
npm run typecheck         # TypeScript checks for main, preload, and renderer
npm test                  # Run smoke & regression test suite
npm run build             # Build production bundles into out/

npm run build:win         # Windows x64 NSIS installer (.exe)
npm run build:mac:apple   # macOS Apple Silicon (.dmg & .zip)
npm run build:mac:intel   # macOS Intel x64 (.dmg & .zip)
npm run build:linux       # Ubuntu/Debian amd64 package (.deb)
```

<details>
<summary><strong>CI &amp; Release Pipeline Details</strong></summary>

- Pushes to `main`, `dev`, or `fix/**` and pull requests targeting `main` or `dev` automatically run `typecheck`, `npm test`, and builds across Windows x64, macOS arm64, macOS x64, and Ubuntu amd64 (with parallel Docker install/AppArmor/purge verification on Ubuntu 22.04, 24.04, and 26.04).
- To publish a release, bump `version` in `package.json` and `package-lock.json` and push a matching tag (e.g. `v1.0.7`) on `main`. GitHub Actions verifies all 6 platform artifacts before publishing the GitHub Release.

</details>

---

## FAQ

- **Why isn't AI responding even though reading works?** — Check your **Base URL**, **API Key**, and **Model ID** in **Settings → Model API**, then click **Test Connection**. If screenshot recognition fails while text Q&A succeeds, switch your **Primary Model** to a vision-capable model (e.g. `gpt-4o`, `gemini-2.5-flash`, `claude-3-5-sonnet`, `qwen-vl-max`).
- **Cannot select text in a scanned PDF?** — Use **Capture Region (`框选识别`)** in the top bar (or `Alt + Drag`) to box formulas, tables, or scanned paragraphs for direct vision translation/explanation.
- **Ubuntu close behavior & uninstall:** — Closing the window quits by default (configurable to minimize-to-tray in **Settings → Web & Window**). Uninstall cleanly with `sudo apt purge moonbeam` (your personal library in `~/.config/MoonBeam/` is preserved).

---

## Contributing & License

Issues, bug reports, and pull requests are welcome! Please run `npm run typecheck && npm test` before submitting a PR.

Licensed under the **MIT License** (see `package.json`).

<sub>Transparency note: Portions of MoonBeam's architecture, UI implementation, and bilingual documentation were developed with AI assistance.</sub>
