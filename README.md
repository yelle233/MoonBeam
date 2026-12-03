<div align="center">
  <img src="./resources/icon.png" width="84" alt="MoonBeam Logo" />
  <h1>MoonBeam (月光)</h1>
  <p><strong>A "Paper-First, Tools-Hidden" immersive AI study workspace — point-and-ask, annotate in place, and dismiss without friction across <code>.pdf</code>, <code>.md</code>, <code>.docx</code>, and <code>.txt</code>.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Version-v1.0.3-2f5e4e?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Ubuntu-2f5e4e?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square" alt="Electron" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square" alt="React" />
    <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License" />
  </p>

  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> · <a href="https://github.com/yelle233/MoonBeam/releases">Download Releases</a>
  </p>
</div>

<p align="center">
  <img src="./docs/screenshots/01-overview-light.png" alt="MoonBeam Light Warm-Paper Overview" width="95%" /><br />
  <sub>Clean warm-paper reading workspace — connect your own LLM API so AI feels like an always-ready teacher right beside your page.</sub>
</p>

> **AI Assistance Disclosure**: This project was developed with AI assistance, including architecture scaffolding, renderer UI implementation, and bilingual documentation.

---

## Why MoonBeam?

When studying research papers, technical documentation, or specialized books, **comprehension roadblocks happen in a split second** — an unfamiliar English term, a convoluted sentence, a sudden mathematical symbol, or a confusing diagram.

In everyday study, getting stuck on those small moments creates constant friction: copying snippets out of the page, explaining background context over and over, hopping back and forth between reading, translating, searching, and note-taking, and losing your place on the page.

**MoonBeam (月光)** converges **reading, lookup, tutoring, structural outlines, web search, and anchored notes** into one calm digital sheet — removing every extra step between noticing a doubt and understanding it.

---

## Core Pain Points & How MoonBeam Solves Them

### 1. High Friction for Small Questions

Even when you are simply stuck on a single phrase like `gradient saturation` on page 14, asking for help often turns into a heavy chore:

1. **Moving the whole context manually**: Switching windows, copying or uploading dozens of pages just to ask one tiny question.
2. **Typing boilerplate explanations**: Having to explain *"Look at the last paragraph of Section 2.1 — what does X refer to here?"* every time.
3. **Slow, heavy turnaround**: Feeding huge chunks of text repeatedly just for a quick definition or translation.
4. **Skipping doubts out of fatigue**: Letting small questions slide until blind spots accumulate and derail the rest of the paper.

#### How MoonBeam Solves It

- **Inline Micro-Popover**: Selecting text immediately surfaces `[译]` `[释]` `[记]` `[问]` right beside the cursor — compressing the act of asking under one second.
- **Automatic Tiered Context Engineering**: Silently packages the document title, global outline digest, and surrounding paragraphs without asking you to write repetitive prompts.
- **Dual-Model Routing**: Routes quick translations to a fast, lightweight model while reserving your flagship or vision model for deep derivations and diagram analysis.

<p align="center">
  <img src="./docs/screenshots/02-selection-popover.png" alt="Selection Popover & Inline Follow-Up" width="90%" /><br />
  <sub>Inline popover with <code>[译]</code> Translate, <code>[释]</code> Explain, <code>[记]</code> Note, and <code>[问]</code> multi-turn follow-up right next to the selection.</sub>
</p>

---

### 2. Scattered Workflow Breaking Reading Flow

Deep reading relies on **Flow** — holding earlier derivations and definitions in working memory. When translation, AI Q&A, web lookup, and note-taking live in separate windows, every switch flushes working memory and forces you to relocate the line you were reading.

```mermaid
flowchart LR
    S1["Centered Paper Reading"] -->|"Select text or Alt+Drag capture"| S2["Inline Translate / Explain / Vision"]
    S2 -->|"Click blank area to dismiss"| S1
    S2 -->|"Slide out on demand"| S3["Q&A Drawer and Web Search"]
    S3 -->|"One-click anchor to passage"| S4["In-Place Document Notes"]
```

#### Three-Tier Progressive Interaction

1. **Lightweight doubts (Inline Popover)**: Click `[译]` or `[释]` for a compact streaming card right beside your cursor; click any blank area to dismiss without ever leaving the line.
2. **Deep follow-ups (Inline `[问]` or Q&A Drawer `Ctrl + L`)**: Continue multi-turn discussions inside the popover or slide out the Q&A drawer with full-text retrieval and web search support.
3. **Knowledge capture (One-Click Save Note)**: Save any explanation directly to the passage (with hover preview cards and 8 highlight colors) inside the same window.

<p align="center">
  <img src="./docs/screenshots/03-note-hover.png" alt="Inline Note Hover Preview" width="90%" /><br />
  <sub>Hover over any highlight to preview, edit, or recolor anchored notes right beside the original text.</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/04-workspace-light.png" alt="MoonBeam Unified Warm-Paper Workspace" width="90%" /><br />
  <sub>Unified warm-paper workspace featuring the collapsible Document Outline (left) and web-grounded Q&amp;A drawer (right) — synchronized Dark Mode is one click away.</sub>
</p>

---

## 5 Extended Learning Barriers Solved

1. **Garbled Math Formulas & Diagrams on Copy**: Hold `Alt + Drag` (or click **框选识别** in the top bar across PDF, Markdown, Word, or TXT) to send a crisp region capture directly to a multimodal model.
2. **Getting Lost in Long Documents**: Open the Left Drawer (`Ctrl + B`) to generate a collapsible **AI Full-Document Guide (`全文导读`)** mapping core theses, progression logic, and prerequisites.
3. **Missing External Prerequisites**: Toggle **Web Search** inside the Q&A drawer (supporting **Baidu**, **Custom AI Search**, **DuckDuckGo**, **Tavily**, **Serper**, **Bocha**, and **SearXNG**) to fetch cited background context.
4. **Disconnected Notes**: Notes anchor bidirectionally to exact flow offsets or normalized PDF coordinates — click any note to jump and flash back to the original passage, or export to Markdown.
5. **Multi-Format Reading & Flexible Model Choices**: Drag `.pdf`, `.md`, `.docx`, or `.txt` into one unified workspace with **12+ model presets and custom OpenAI-compatible endpoints** (including local **Ollama** and **LM Studio**).

---

## Key Capabilities

| Capability | Design & Benefit |
| :--- | :--- |
| **Distraction-Free Paper-First Workspace** | Drawers collapsed by default, frameless titlebar, synchronized light and dark warm-paper themes, KaTeX math, and dual PDF layout modes (scroll / paged). |
| **Zero-Friction Context Asking** | Micro-popover + tiered context assembly + `Alt + Drag` region capture lets you point and ask wherever a doubt appears. |
| **Balanced Speed, Quality & Cost** | Dual-model routing pairs a fast model for instant word translation with a flagship or vision model for derivations, outlines, and screenshots. |
| **Unified Multi-Format Base & Anchored Notes** | `.pdf`, `.md`, `.docx`, and `.txt` share one outline, Q&A, and anchored note workflow with one-click `.md` export. |
| **Local-First Privacy & Desktop Performance** | Built on Electron + `node:sqlite` FTS5 full-text search + OS-backed key storage (`safeStorage`) key encryption, with system tray / Menu Bar minimization. |

<p align="center">
  <img src="./docs/screenshots/05-settings.png" alt="MoonBeam Settings & Model Presets" width="90%" /><br />
  <sub>12+ built-in model presets, custom preset saving, customizable system prompts, and pluggable web search engines.</sub>
</p>

---

## Typical Study Scenarios

- **Scenario A · Reading Top-Tier English PDF Papers**: Import a PDF, click **生成脉络** for an architectural overview, select unfamiliar terms for instant `[译]`, use `Alt + Drag` on complex equations or diagrams for symbol-by-symbol breakdown, and save key takeaways as anchored notes.
- **Scenario B · Learning Open-Source Docs & Markdown Guides**: Drop in `.md` tutorials with KaTeX math and code highlighting, select abstract concepts for contextual `[释]` examples, and continue `[问]` multi-turn follow-ups or toggle web search until clear.
- **Scenario C · Digesting Long Word / TXT Reports**: Import `.docx` or `.txt` files for clean book-like typography and heading extraction, use the collapsible outline to target key chapters, annotate in place, and export a clean Markdown summary.

---

## Shortcuts, Download & Build

| Shortcut (Windows / macOS) | Action |
| :--- | :--- |
| `Ctrl + B` / `⌘ + B` | Toggle Left Drawer (Outline & Library) |
| `Ctrl + L` / `⌘ + L` | Toggle Right Drawer (Q&A & Notes) |
| `Ctrl + O` / `⌘ + O` | Import local document(s) (`PDF` / `MD` / `DOCX` / `TXT`) |
| `Alt + Drag` / `⌥ + Drag` | Capture a region to translate or explain |
| `F11` / `⌃ + ⌘ + F` | Toggle fullscreen distraction-free reading |
| `⌘ + ,` (macOS) | Open Settings |
| `Esc` | Close settings, popover, hover preview, or capture mode |

### Download or Build

Choose your platform on [GitHub Releases](https://github.com/yelle233/MoonBeam/releases).

| Platform | Package |
| :--- | :--- |
| Windows 10/11 x64 | NSIS installer (`.exe`) |
| macOS Apple Silicon (`arm64`) | `.dmg` or `.zip` for `arm64` |
| macOS Intel (`x64`) | `.dmg` or `.zip` for `x64` |
| Ubuntu 22.04 / 24.04 / 26.04 (`amd64`) | `.deb` |

On Ubuntu, run `sudo apt install ./<downloaded-package>.deb` with the downloaded filename. Use `sudo apt purge moonbeam` to remove the package. Closing the window exits by default and can be switched to system tray in **Settings**. If the desktop reserves `Alt + Drag`, use the region capture button in the top bar. Set `ELECTRON_OZONE_PLATFORM_HINT=auto` to enable native Wayland scaling.

To build from source, use Node.js 22 or newer and run the matching command on the target OS.

```bash
git clone https://github.com/yelle233/MoonBeam.git
cd MoonBeam
npm ci
npm run dev              # Development mode
npm run typecheck        # Typecheck
npm test                 # Smoke tests
npm run build:win        # Windows x64 .exe
npm run build:mac:apple  # Apple Silicon .dmg and .zip
npm run build:mac:intel  # Intel Mac .dmg and .zip
npm run build:linux      # Ubuntu amd64 .deb
```

Local data lives in `%APPDATA%\MoonBeam\` on Windows, `~/Library/Application Support/MoonBeam/` on macOS, and `~/.config/MoonBeam/` on Linux. Use `MOONBEAM_DATA_DIR` to override the directory.

### CI and Releases

Pushes to `dev` or `main` and pull requests targeting either branch run the four platform builds. Download the packages from the workflow run's **Artifacts** section. Each filename ends in the 12-character commit SHA before the extension.

For a release, update the version in `package.json` and `package-lock.json`, merge the version commit into `main`, and push the matching `v` tag. For example, use `v1.0.4` for version `1.0.4`. Actions publishes a single GitHub Release after all four builds pass and all six packages are present.

Released under the MIT License.
