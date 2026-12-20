# Comic Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Stage 1 cross-platform local comic reading (`.cbz` / `.zip` archives and local image folders) across Desktop (Windows/macOS/Linux) and Android, featuring seamless strip, single-page, and smart double-spread (RTL/LTR) layouts, high-resolution AI region capture/translation, page-anchored notes, and unified bookshelf integration.

**Architecture:** Extend `DocFormat` with `'comic'` and `DocumentAnchor` with `{ kind: 'comic', pageNumber, rects, quote?, imagePath? }`, keeping core SQLite schemas unchanged while storing a versioned `v: 1` `files/<docId>-assets/comic.json` manifest (作品 → 章节 → 页面) designed for Stage 2 online comic site parity. On Desktop and Android, `.cbz` archives are streamed into `files/` and served page-by-page on demand via `moonbeam-asset://files/comic/<docId>/<pageIndex>` using byte-offset ZIP entry reads (no full-archive extraction or base64 overhead), while pure shared layout/sort modules drive dedicated `ComicReader` and `MobileComicReader` components.

**Tech Stack:** Electron 35, React 19, TypeScript 5.7, Vite 6, Node.js 22 (`node:zlib`, `node:fs`, `node:crypto`, `node:test`), Kotlin + Android `ZipFile` + `DocumentFile` (SAF OpenDocumentTree) + `WebViewAssetLoader`.

## Global Constraints

- Stage 1 supports `.cbz` / `.zip` archives and local image folders on both Desktop and Android; `.cbr` (RAR), encrypted archives, full-book background OCR, and built-in third-party comic site scrapers are explicitly out of scope.
- Whitelisted image extensions: `.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.avif`, `.bmp`; reject archive entries exceeding `30 * 1024 * 1024` bytes per page, `5000` total pages, or `2 * 1024 * 1024 * 1024` bytes total uncompressed size, plus encryption flag `bit 0`, non-PKZIP magic, or path traversal (`..`, leading `/` or `\`, drive letters `^[a-zA-Z]:`).
- Strip layout (`strip`) uses `gap: 0` seamless vertical stacking with a `±4` page viewport virtualization window; double spread (`double`) treats any page with `width / height > 1.15` as a solo wide spread and honors `singleCover` and `rtl`/`ltr` direction; default mode infers `'strip'` when average sample `height / width >= 2.2`, otherwise `'single'`.
- All verification gates (`npm run typecheck`, `npm test` including `tests/comic.test.mjs`, `npm run build`, and `npm run build:mobile`) must pass before finishing.

---

## File Structure

### Created Files
- `src/shared/comicSort.ts` — Path sanitization, image MIME detection, numeric-aware natural sorting (`2.jpg < 10.jpg`), and hierarchical chapter builder (`ComicChapter[]` + `ComicPage[]`).
- `src/shared/comicLayout.ts` — Pure cross-platform layout engine (`detectWideSpread`, `inferDefaultComicPrefs`, `buildComicSpreads`, `findSpreadIndexForPage`, `stepComicSpread`).
- `src/main/comicArchive.ts` — Desktop streaming `.cbz`/`.zip` EOCD/central-directory indexer (UTF-8/GB18030/Shift-JIS fallback), byte-offset single-page reader (`readCbzPageBytes`), `archiveComicFolder`, `isComicImageDirectory`, `readOrRebuildComicManifest`, and `ComicManifestCache`.
- `src/renderer/src/engine/comicPrefs.ts` — Per-document `localStorage` (`moonbeam:comic-prefs:v1`) preference storage for `{ mode, direction, singleCover, fitMode }`.
- `src/renderer/src/components/ComicReader.tsx` — Desktop reader supporting virtualized strip, single/double spread, RTL/LTR, zoom/pan, 3-zone click & keyboard nav, scrubber + 2–3 page preloader, high-res canvas capture, and 8-color `kind: 'comic'` note overlays.
- `src/renderer/src/styles/comic.css` — Desktop comic stage, gapless strip, spread framing, page capture box, and anchored note box styles.
- `android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt` — Android streaming `.cbz`/`.zip` archive indexer, SAF `DocumentFile` folder importer, `ZipFile` LRU pool (max 4 handles), and PNG cover generator.
- `src/mobile/components/MobileComicReader.tsx` — Android comic reader with narrow-screen (`< 720px`) double-to-single fallback, swipe/tap navigation, pinch/double-tap zoom, virtualized strip, debounced scrubber, region capture, and note overlays.
- `tests/comic.test.mjs` — Automated unit, archive e2e, and cross-platform wiring tests for comic support.

### Modified Files
- `package.json` — Add `tests/comic.test.mjs` to the `"test"` script.
- `src/shared/types.ts` — Extend `DocFormat`, `DocumentAnchor`, `BanduApi`, and export `ComicManifest` / `ComicChapter` / `ComicPage` / `ComicViewPrefs` types.
- `src/main/index.ts` — Handle virtual `moonbeam-asset://files/comic/<docId>/<pageIndex>` route via `comicArchive.ts`.
- `src/main/ipc.ts` — Support `.cbz` / comic-folder import, `doc:import-comic-folder`, `doc:read-comic-manifest`, smart drop detection, and `convertImageCoverToPng`.
- `src/preload/index.ts` — Expose `importComicFolder` and `readComicManifest` on `window.api`.
- `src/main/exporter.ts` — Format `kind: 'comic'` page labels during Markdown note export.
- `src/renderer/src/engine/prompts.ts` — Adapt `buildVisionTranslateMessages` when `docFormat === 'comic'`.
- `src/renderer/src/engine/formatLabels.ts` — Add `comic: '漫画'` label and `COMIC` short pill.
- `src/renderer/src/App.tsx`, `TopBar.tsx`, `Bookshelf.tsx`, `BookshelfControls.tsx`, `SelectionPopover.tsx`, `RightDrawer.tsx` — Wire `'comic'` routing, topbar controls, bookshelf filter/badge & folder import, outline chapters, AI full-text toggle hiding, and popover `docFormat`.
- `android/app/src/main/java/com/moonbeam/reader/MainActivity.kt` — Register `.cbz` / `OpenDocumentTree` folder pickers, `moonbeam-asset://files/comic/<docId>/<pageIndex>` interception, and native bridge handlers.
- `src/mobile/nativeBridge.ts`, `src/mobile/components/MobileReader.tsx`, `src/mobile/components/MobileBookshelf.tsx`, `src/mobile/components/MobileSelectionBar.tsx`, `src/mobile/styles/mobile.css` — Wire Android comic reader, bookshelf filters/imports, and mobile comic styling.

---

### Task 1: Shared Comic Types, Natural Sorter & Chapter Builder

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `package.json`
- Create: `src/shared/comicSort.ts`
- Create: `tests/comic.test.mjs`

**Interfaces:**
- Produces (`src/shared/types.ts`):
  - `DocFormat` (`... | 'comic'`), `ComicSourceKind`, `ComicPageLocator`, `ComicChapter`, `ComicPage`, `ComicManifest`, `ComicLayoutMode`, `ComicReadDirection`, `ComicFitMode`, `ComicViewPrefs`, `DocumentAnchor` (`... | { kind: 'comic'; pageNumber: number; rects: Array<{ x: number; y: number; w: number; h: number }>; quote?: string; imagePath?: string }`)
  - `BanduApi.importComicFolder: () => Promise<ImportResult>`
  - `BanduApi.readComicManifest: (docId: string) => Promise<ComicManifest>`
- Produces (`src/shared/comicSort.ts`):
  - `COMIC_IMAGE_EXTS: Set<string>`
  - `guessComicMime(filename: string): string | null`
  - `isSafeComicEntryPath(rawPath: string): boolean`
  - `compareComicPaths(a: string, b: string): number`
  - `buildComicStructure<T extends { relPath: string }>(entries: T[], mapLocator: (entry: T, index: number) => ComicPageLocator): { chapters: ComicChapter[]; pages: ComicPage[] }`

- [ ] **Step 1: Write the failing test in `tests/comic.test.mjs` and add to `package.json`**

Edit `package.json`:
```json
    "test": "node --test tests/smoke.mjs tests/docsite.test.mjs tests/comic.test.mjs",
```

Create `tests/comic.test.mjs`:
```js
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { createServer } from 'vite'

function createModuleLoader() {
  return createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'electron') return '\0test-electron'
        return null
      },
      load(id) {
        if (id === '\0test-electron') {
          return 'export const safeStorage = { isEncryptionAvailable: () => false }; export const nativeImage = {}; export const net = null;'
        }
        return null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
}

test('comicSort performs numeric natural sorting, filters unsafe entries, and groups multi-chapter directories', async () => {
  const server = await createModuleLoader()
  try {
    const {
      compareComicPaths,
      buildComicStructure,
      guessComicMime,
      isSafeComicEntryPath
    } = await server.ssrLoadModule('/src/shared/comicSort.ts')

    assert.equal(guessComicMime('001.JPG'), 'image/jpeg')
    assert.equal(guessComicMime('spread.webp'), 'image/webp')
    assert.equal(guessComicMime('notes.txt'), null)
    assert.equal(isSafeComicEntryPath('__MACOSX/._001.jpg'), false)
    assert.equal(isSafeComicEntryPath('.hidden/001.jpg'), false)
    assert.equal(isSafeComicEntryPath('../escape.png'), false)
    assert.equal(isSafeComicEntryPath('C:\\comic\\01.jpg'), false)
    assert.equal(isSafeComicEntryPath('第2话/10.png'), true)

    const unsorted = [
      '第10话/10.jpg',
      '第2话/10.jpg',
      '第2话/2.jpg',
      '第2话/1.jpg',
      '第10话/2.jpg'
    ]
    assert.deepEqual([...unsorted].sort(compareComicPaths), [
      '第2话/1.jpg',
      '第2话/2.jpg',
      '第2话/10.jpg',
      '第10话/2.jpg',
      '第10话/10.jpg'
    ])

    const structured = buildComicStructure(
      [
        { relPath: '第10话/10.jpg', mime: 'image/jpeg' },
        { relPath: '第2话/2.jpg', mime: 'image/jpeg' },
        { relPath: '第2话/1.jpg', mime: 'image/jpeg' }
      ],
      (entry) => ({ kind: 'file', relPath: `pages/${entry.relPath}` })
    )
    assert.equal(structured.chapters.length, 2)
    assert.deepEqual(
      structured.chapters.map((c) => ({ title: c.title, startPage: c.startPage, pageCount: c.pageCount })),
      [
        { title: '第2话', startPage: 1, pageCount: 2 },
        { title: '第10话', startPage: 3, pageCount: 1 }
      ]
    )
    assert.equal(structured.pages[0].index, 1)
    assert.equal(structured.pages[2].chapterId, structured.chapters[1].id)

    // Single wrapper folder collapses into 1 implicit chapter
    const flat = buildComicStructure(
      [
        { relPath: 'OneVolume/002.png', mime: 'image/png' },
        { relPath: 'OneVolume/001.png', mime: 'image/png' }
      ],
      (entry) => ({ kind: 'file', relPath: entry.relPath })
    )
    assert.equal(flat.chapters.length, 1)
    assert.equal(flat.pages.map((p) => p.name).join(','), '001.png,002.png')
  } finally {
    await server.close()
  }
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/comic.test.mjs`
Expected: FAIL with `Cannot find module '/home/ma/codes/MoonBeam/src/shared/comicSort.ts'` (or similar SSR load error).

- [ ] **Step 3: Update `src/shared/types.ts` and implement `src/shared/comicSort.ts`**

In `src/shared/types.ts`:
1. Update `DocFormat`:
```ts
export type DocFormat = 'pdf' | 'md' | 'docx' | 'txt' | 'epub' | 'html' | 'comic'
```
2. Extend `DocumentAnchor`:
```ts
export type DocumentAnchor =
  | {
      kind: 'flow'
      headingId?: string
      blockIndex: number
      startOffset: number
      endOffset: number
      endBlockIndex?: number
      endBlockOffset?: number
      quote: string
      prefix?: string
      suffix?: string
      imagePath?: string
    }
  | {
      kind: 'pdf'
      pageNumber: number
      rects: Array<{ x: number; y: number; w: number; h: number }>
      quote?: string
      imagePath?: string
    }
  | {
      kind: 'comic'
      pageNumber: number
      rects: Array<{ x: number; y: number; w: number; h: number }>
      quote?: string
      imagePath?: string
    }
```
3. Add Comic domain types after `DocumentAnchor`:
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
      relPath: string
    }
  | {
      kind: 'remote'
      url: string
      cacheKey?: string
    }

export interface ComicChapter {
  id: string
  index: number
  title: string
  startPage: number
  pageCount: number
  remoteUrl?: string
  cached?: boolean
}

export interface ComicPage {
  index: number
  chapterId: string
  name: string
  mime: string
  width?: number
  height?: number
  locator: ComicPageLocator
}

export interface ComicManifest {
  v: number
  sourceKind: ComicSourceKind
  chapters: ComicChapter[]
  pages: ComicPage[]
  sourceMeta?: {
    sourceUrl: string
    sourcePluginId: string
    remoteId?: string
    lastSyncedAt?: number
  }
}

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
4. Add to `BanduApi`:
```ts
  importComicFolder: () => Promise<ImportResult>
  readComicManifest: (docId: string) => Promise<ComicManifest>
```

Create `src/shared/comicSort.ts`:
```ts
import type { ComicChapter, ComicPage, ComicPageLocator } from './types'

export const COMIC_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp'])

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp'
}

export function normalizeComicPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
}

export function guessComicMime(filename: string): string | null {
  const clean = normalizeComicPath(filename)
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return null
  const ext = clean.slice(dot).toLowerCase()
  return MIME_BY_EXT[ext] ?? null
}

export function isSafeComicEntryPath(rawPath: string): boolean {
  if (!rawPath) return false
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(rawPath)) return false
  const normalized = normalizeComicPath(rawPath)
  if (!normalized || normalized.endsWith('/')) return false
  const parts = normalized.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) return false
  if (parts.some((p) => p === '__MACOSX' || p.startsWith('.'))) return false
  const base = parts[parts.length - 1]
  if (base === 'Thumbs.db' || base === 'desktop.ini') return false
  return guessComicMime(base) !== null
}

const naturalCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function splitNaturalTokens(segment: string): Array<string | number> {
  const tokens: Array<string | number> = []
  let i = 0
  while (i < segment.length) {
    const code = segment.charCodeAt(i)
    if (code >= 48 && code <= 57) {
      let j = i + 1
      while (j < segment.length && segment.charCodeAt(j) >= 48 && segment.charCodeAt(j) <= 57) j++
      tokens.push(Number(segment.slice(i, j)))
      i = j
    } else {
      let j = i + 1
      while (j < segment.length && (segment.charCodeAt(j) < 48 || segment.charCodeAt(j) > 57)) j++
      tokens.push(segment.slice(i, j))
      i = j
    }
  }
  return tokens
}

function compareNaturalSegment(a: string, b: string): number {
  const ta = splitNaturalTokens(a)
  const tb = splitNaturalTokens(b)
  const len = Math.min(ta.length, tb.length)
  for (let i = 0; i < len; i++) {
    const va = ta[i]
    const vb = tb[i]
    if (typeof va === 'number' && typeof vb === 'number') {
      if (va !== vb) return va - vb
    } else {
      const cmp = naturalCollator.compare(String(va), String(vb))
      if (cmp !== 0) return cmp
    }
  }
  return ta.length - tb.length || naturalCollator.compare(a, b)
}

export function compareComicPaths(a: string, b: string): number {
  const pa = normalizeComicPath(a).split('/')
  const pb = normalizeComicPath(b).split('/')
  const len = Math.min(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const cmp = compareNaturalSegment(pa[i], pb[i])
    if (cmp !== 0) return cmp
  }
  return pa.length - pb.length
}

export interface RawComicSortInput {
  relPath: string
  mime: string
  width?: number
  height?: number
}

export function buildComicStructure<T extends RawComicSortInput>(
  rawEntries: T[],
  mapLocator: (entry: T, oneBasedIndex: number) => ComicPageLocator
): { chapters: ComicChapter[]; pages: ComicPage[] } {
  const sorted = [...rawEntries].sort((a, b) => compareComicPaths(a.relPath, b.relPath))
  const chapterKeyFor = (relPath: string): string => {
    const parts = normalizeComicPath(relPath).split('/')
    if (parts.length <= 1) return ''
    return parts.slice(0, -1).join('/')
  }

  const keys = sorted.map((item) => chapterKeyFor(item.relPath))
  const nonEmptyKeys = keys.filter(Boolean)
  let sharedPrefix = ''
  if (nonEmptyKeys.length === sorted.length && nonEmptyKeys.length > 0) {
    const firstRoot = nonEmptyKeys[0].split('/')[0]
    if (nonEmptyKeys.every((k) => k === firstRoot || k.startsWith(`${firstRoot}/`))) {
      sharedPrefix = firstRoot
    }
  }

  const normalizeChapterTitle = (key: string): string => {
    if (!key) return '正文'
    if (sharedPrefix && key === sharedPrefix) return sharedPrefix
    if (sharedPrefix && key.startsWith(`${sharedPrefix}/`)) {
      return key.slice(sharedPrefix.length + 1)
    }
    return key
  }

  const chapters: ComicChapter[] = []
  const pages: ComicPage[] = []
  const chapterMap = new Map<string, ComicChapter>()

  sorted.forEach((entry, idx) => {
    const pageIndex = idx + 1
    const cleanRel = normalizeComicPath(entry.relPath)
    const parts = cleanRel.split('/')
    const name = parts[parts.length - 1] || `page-${pageIndex}`
    const title = normalizeChapterTitle(keys[idx])
    let chapter = chapterMap.get(title)
    if (!chapter) {
      chapter = {
        id: `ch-${chapters.length + 1}`,
        index: chapters.length,
        title,
        startPage: pageIndex,
        pageCount: 0
      }
      chapters.push(chapter)
      chapterMap.set(title, chapter)
    }
    chapter.pageCount += 1
    pages.push({
      index: pageIndex,
      chapterId: chapter.id,
      name,
      mime: entry.mime,
      ...(entry.width && entry.height ? { width: entry.width, height: entry.height } : {}),
      locator: mapLocator(entry, pageIndex)
    })
  })

  return { chapters, pages }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/comic.test.mjs`
Expected: PASS (`1/1`).

- [ ] **Step 5: Commit**

```bash
git add package.json src/shared/types.ts src/shared/comicSort.ts tests/comic.test.mjs
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "feat(comic): add shared comic types, natural path sorter, and chapter builder"
```

---

### Task 2: Shared Comic Layout Engine & Per-Document Preferences

**Files:**
- Create: `src/shared/comicLayout.ts`
- Create: `src/renderer/src/engine/comicPrefs.ts`
- Modify: `tests/comic.test.mjs`

**Interfaces:**
- Consumes (`src/shared/types.ts`): `ComicPage`, `ComicViewPrefs`, `ComicLayoutMode`, `ComicReadDirection`, `ComicFitMode`
- Produces (`src/shared/comicLayout.ts`):
  - `export interface ComicSpread { id: string; spreadIndex: number; pageNumbers: number[]; displayPages: ComicPage[] }`
  - `detectWideSpread(width?: number, height?: number): boolean`
  - `inferDefaultComicPrefs(dimensions: Array<{ width?: number; height?: number }>): ComicViewPrefs`
  - `buildComicSpreads(pages: ComicPage[], prefs: Pick<ComicViewPrefs, 'mode' | 'direction' | 'singleCover'>): ComicSpread[]`
  - `findSpreadIndexForPage(spreads: ComicSpread[], pageNumber: number): number`
  - `stepComicSpread(currentPage: number, action: 'left' | 'right' | 'next' | 'prev', spreads: ComicSpread[], direction: ComicReadDirection): number`
- Produces (`src/renderer/src/engine/comicPrefs.ts`):
  - `getStoredComicPrefs(docId: string): ComicViewPrefs | null`
  - `resolveComicPrefs(docId: string, sampleDimensions: Array<{ width?: number; height?: number }>): ComicViewPrefs`
  - `saveComicPrefs(docId: string, prefs: ComicViewPrefs): void`

- [ ] **Step 1: Append failing tests to `tests/comic.test.mjs`**

```js
test('comicLayout builds strip/single/double spreads, isolates wide spreads, and maps RTL/LTR steps', async () => {
  const server = await createModuleLoader()
  try {
    const {
      detectWideSpread,
      inferDefaultComicPrefs,
      buildComicSpreads,
      findSpreadIndexForPage,
      stepComicSpread
    } = await server.ssrLoadModule('/src/shared/comicLayout.ts')
    const {
      getStoredComicPrefs,
      resolveComicPrefs,
      saveComicPrefs
    } = await server.ssrLoadModule('/src/renderer/src/engine/comicPrefs.ts')

    assert.equal(detectWideSpread(1600, 1200), true)
    assert.equal(detectWideSpread(800, 1200), false)

    assert.equal(inferDefaultComicPrefs([{ width: 800, height: 3000 }, { width: 800, height: 2400 }]).mode, 'strip')
    assert.equal(inferDefaultComicPrefs([{ width: 900, height: 1300 }]).mode, 'single')

    const pages = [
      { index: 1, chapterId: 'ch-1', name: '01.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p1' } },
      { index: 2, chapterId: 'ch-1', name: '02.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p2' } },
      { index: 3, chapterId: 'ch-1', name: '03.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p3' } },
      { index: 4, chapterId: 'ch-1', name: '04_wide.jpg', mime: 'image/jpeg', width: 1800, height: 1300, locator: { kind: 'file', relPath: 'p4' } },
      { index: 5, chapterId: 'ch-1', name: '05.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p5' } },
      { index: 6, chapterId: 'ch-1', name: '06.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p6' } }
    ]

    const rtlSpreads = buildComicSpreads(pages, { mode: 'double', direction: 'rtl', singleCover: true })
    assert.deepEqual(
      rtlSpreads.map((s) => s.displayPages.map((p) => p.index)),
      [[1], [3, 2], [4], [6, 5]]
    )
    assert.equal(findSpreadIndexForPage(rtlSpreads, 3), 1)
    assert.equal(stepComicSpread(2, 'left', rtlSpreads, 'rtl'), 4)
    assert.equal(stepComicSpread(4, 'right', rtlSpreads, 'rtl'), 2)

    const ltrSpreads = buildComicSpreads(pages, { mode: 'double', direction: 'ltr', singleCover: false })
    assert.deepEqual(
      ltrSpreads.map((s) => s.displayPages.map((p) => p.index)),
      [[1, 2], [3], [4], [5, 6]]
    )
    assert.equal(stepComicSpread(1, 'right', ltrSpreads, 'ltr'), 3)

    const origLS = globalThis.localStorage
    const store = new Map()
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) }
    }
    try {
      assert.equal(getStoredComicPrefs('c1'), null)
      const initial = resolveComicPrefs('c1', [{ width: 800, height: 2200 }])
      assert.equal(initial.mode, 'strip')
      saveComicPrefs('c1', { mode: 'double', direction: 'ltr', singleCover: false, fitMode: 'contain' })
      assert.deepEqual(resolveComicPrefs('c1', [{ width: 800, height: 2200 }]), {
        mode: 'double',
        direction: 'ltr',
        singleCover: false,
        fitMode: 'contain'
      })
    } finally {
      if (origLS === undefined) delete globalThis.localStorage
      else globalThis.localStorage = origLS
    }
  } finally {
    await server.close()
  }
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/comic.test.mjs`
Expected: FAIL on missing `src/shared/comicLayout.ts`.

- [ ] **Step 3: Implement `src/shared/comicLayout.ts` and `src/renderer/src/engine/comicPrefs.ts`**

Create `src/shared/comicLayout.ts`:
```ts
import type { ComicPage, ComicReadDirection, ComicViewPrefs } from './types'

export interface ComicSpread {
  id: string
  spreadIndex: number
  pageNumbers: number[]
  displayPages: ComicPage[]
}

export function detectWideSpread(width?: number, height?: number): boolean {
  if (!width || !height || width <= 0 || height <= 0) return false
  return width / height > 1.15
}

export function inferDefaultComicPrefs(
  dimensions: Array<{ width?: number; height?: number }>
): ComicViewPrefs {
  const valid = dimensions.filter(
    (d): d is { width: number; height: number } =>
      typeof d.width === 'number' && typeof d.height === 'number' && d.width > 0 && d.height > 0
  )
  if (valid.length > 0) {
    const avgRatio = valid.reduce((sum, d) => sum + d.height / d.width, 0) / valid.length
    if (avgRatio >= 2.2) {
      return { mode: 'strip', direction: 'ltr', singleCover: true, fitMode: 'width' }
    }
  }
  return { mode: 'single', direction: 'rtl', singleCover: true, fitMode: 'contain' }
}

export function buildComicSpreads(
  pages: ComicPage[],
  prefs: Pick<ComicViewPrefs, 'mode' | 'direction' | 'singleCover'>
): ComicSpread[] {
  if (pages.length === 0) return []
  if (prefs.mode !== 'double') {
    return pages.map((page, spreadIndex) => ({
      id: `p-${page.index}`,
      spreadIndex,
      pageNumbers: [page.index],
      displayPages: [page]
    }))
  }

  const spreads: ComicSpread[] = []
  let i = 0
  while (i < pages.length) {
    const first = pages[i]
    const isCover = i === 0 && prefs.singleCover
    if (isCover || detectWideSpread(first.width, first.height)) {
      spreads.push({
        id: `s-${first.index}`,
        spreadIndex: spreads.length,
        pageNumbers: [first.index],
        displayPages: [first]
      })
      i += 1
      continue
    }

    const second = pages[i + 1]
    if (!second || detectWideSpread(second.width, second.height)) {
      spreads.push({
        id: `s-${first.index}`,
        spreadIndex: spreads.length,
        pageNumbers: [first.index],
        displayPages: [first]
      })
      i += 1
      continue
    }

    spreads.push({
      id: `s-${first.index}-${second.index}`,
      spreadIndex: spreads.length,
      pageNumbers: [first.index, second.index],
      displayPages: prefs.direction === 'rtl' ? [second, first] : [first, second]
    })
    i += 2
  }
  return spreads
}

export function findSpreadIndexForPage(spreads: ComicSpread[], pageNumber: number): number {
  if (spreads.length === 0) return -1
  const exact = spreads.findIndex((s) => s.pageNumbers.includes(pageNumber))
  if (exact >= 0) return exact
  return Math.max(0, Math.min(spreads.length - 1, pageNumber - 1))
}

export function stepComicSpread(
  currentPage: number,
  action: 'left' | 'right' | 'next' | 'prev',
  spreads: ComicSpread[],
  direction: ComicReadDirection
): number {
  if (spreads.length === 0) return 1
  const idx = findSpreadIndexForPage(spreads, currentPage)
  const logicalDelta =
    action === 'next'
      ? 1
      : action === 'prev'
        ? -1
        : direction === 'rtl'
          ? action === 'left'
            ? 1
            : -1
          : action === 'right'
            ? 1
            : -1
  const nextIdx = Math.max(0, Math.min(spreads.length - 1, idx + logicalDelta))
  return spreads[nextIdx].pageNumbers[0]
}
```

Create `src/renderer/src/engine/comicPrefs.ts`:
```ts
import { inferDefaultComicPrefs } from '../../../shared/comicLayout'
import type { ComicViewPrefs } from '../../../shared/types'

const STORAGE_KEY = 'moonbeam:comic-prefs:v1'

function loadMap(): Record<string, ComicViewPrefs> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, ComicViewPrefs>)
      : {}
  } catch {
    return {}
  }
}

export function getStoredComicPrefs(docId: string): ComicViewPrefs | null {
  const entry = loadMap()[docId]
  if (!entry) return null
  if (
    (entry.mode === 'strip' || entry.mode === 'single' || entry.mode === 'double') &&
    (entry.direction === 'rtl' || entry.direction === 'ltr') &&
    (entry.fitMode === 'contain' || entry.fitMode === 'width')
  ) {
    return {
      mode: entry.mode,
      direction: entry.direction,
      singleCover: Boolean(entry.singleCover),
      fitMode: entry.fitMode
    }
  }
  return null
}

export function resolveComicPrefs(
  docId: string,
  sampleDimensions: Array<{ width?: number; height?: number }>
): ComicViewPrefs {
  return getStoredComicPrefs(docId) ?? inferDefaultComicPrefs(sampleDimensions)
}

export function saveComicPrefs(docId: string, prefs: ComicViewPrefs): void {
  try {
    const map = loadMap()
    map[docId] = prefs
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    // Ignore storage quota errors
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/comic.test.mjs`
Expected: PASS (`2/2`).

- [ ] **Step 5: Commit**

```bash
git add src/shared/comicLayout.ts src/renderer/src/engine/comicPrefs.ts tests/comic.test.mjs
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "feat(comic): add shared comic layout engine and per-book preferences"
```

---

### Task 3: Desktop Comic Archive Engine, `moonbeam-asset://` Handler, IPC & Export

**Files:**
- Create: `src/main/comicArchive.ts`
- Modify: `src/main/index.ts:484-514`
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/main/exporter.ts:45-58`
- Modify: `tests/comic.test.mjs`

**Interfaces:**
- Consumes (`src/shared/comicSort.ts`): `buildComicStructure`, `guessComicMime`, `isSafeComicEntryPath`, `compareComicPaths`, `normalizeComicPath`
- Consumes (`src/shared/textEncoding.ts`): `decodeTextBytes`
- Produces (`src/main/comicArchive.ts`):
  - `export const MAX_COMIC_PAGE_BYTES = 30 * 1024 * 1024`
  - `export const MAX_COMIC_PAGES = 5000`
  - `copyFileAndHashSha256(srcPath: string, destPath: string): Promise<string>`
  - `buildAndWriteCbzManifest(cbzAbsPath: string, docId: string, filesDir: string): { manifest: ComicManifest; coverBytes: Buffer | null }`
  - `isComicImageDirectory(dirPath: string): boolean`
  - `computeFolderComicHash(folderPath: string): string`
  - `archiveComicFolder(folderPath: string, docId: string, filesDir: string): { manifest: ComicManifest; coverBytes: Buffer | null; fileHash: string }`
  - `readOrRebuildComicManifest(docId: string, docFilePath: string | null, rootDir: string, filesDir: string): ComicManifest`
  - `readCbzPageBytes(cbzAbsPath: string, page: ComicPage): Buffer`
  - `class ComicManifestCache` (`get(docId, docFilePath, rootDir, filesDir): ComicManifest`, `invalidate(docId): void`)

- [ ] **Step 1: Append failing tests to `tests/comic.test.mjs`**

```js
test('comicArchive parses Stored+Deflate CBZ with GBK names, rejects fake RAR/encrypted/traversal, reads pages by offset, and archives folders', async () => {
  const server = await createModuleLoader()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-arch-'))
  try {
    const {
      buildAndWriteCbzManifest,
      readCbzPageBytes,
      archiveComicFolder,
      isComicImageDirectory,
      readOrRebuildComicManifest,
      copyFileAndHashSha256
    } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { formatNotesAsMarkdown } = await server.ssrLoadModule('/src/main/exporter.ts')

    function makeZip(entries) {
      const locals = []
      const centrals = []
      let offset = 0
      for (const e of entries) {
        const nameBuf = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8')
        const raw = e.data
        const method = e.deflate ? 8 : 0
        const comp = e.deflate ? zlib.deflateRawSync(raw) : raw
        const flags = e.flags ?? (e.gbk ? 0 : 0x0800)
        const lh = Buffer.alloc(30 + nameBuf.length)
        lh.writeUInt32LE(0x04034b50, 0)
        lh.writeUInt16LE(20, 4)
        lh.writeUInt16LE(flags, 6)
        lh.writeUInt16LE(method, 8)
        lh.writeUInt32LE(comp.length, 18)
        lh.writeUInt32LE(raw.length, 22)
        lh.writeUInt16LE(nameBuf.length, 26)
        nameBuf.copy(lh, 30)
        locals.push(lh, comp)

        const ch = Buffer.alloc(46 + nameBuf.length)
        ch.writeUInt32LE(0x02014b50, 0)
        ch.writeUInt16LE(20, 6)
        ch.writeUInt16LE(flags, 8)
        ch.writeUInt16LE(method, 10)
        ch.writeUInt32LE(comp.length, 20)
        ch.writeUInt32LE(raw.length, 24)
        ch.writeUInt16LE(nameBuf.length, 28)
        ch.writeUInt32LE(offset, 42)
        nameBuf.copy(ch, 46)
        centrals.push(ch)
        offset += lh.length + comp.length
      }
      const cd = Buffer.concat(centrals)
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(entries.length, 8)
      eocd.writeUInt16LE(entries.length, 10)
      eocd.writeUInt32LE(cd.length, 12)
      eocd.writeUInt32LE(offset, 16)
      return Buffer.concat([...locals, cd, eocd])
    }

    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    const fakeWebp = Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 ', 'latin1')
    // GBK bytes for "第2话/01.png"
    const gbkName = Buffer.from([0xb5, 0xda, 0x32, 0xbb, 0xb0, 0x2f, 0x30, 0x31, 0x2e, 0x70, 0x6e, 0x67])
    const cbzBuf = makeZip([
      { name: '__MACOSX/._01.png', data: tinyPng },
      { name: 'Ch10/02.webp', data: fakeWebp, deflate: true },
      { name: gbkName, data: tinyPng, gbk: true, deflate: false }
    ])

    const filesDir = path.join(root, 'files')
    fs.mkdirSync(filesDir, { recursive: true })
    const srcCbz = path.join(root, 'sample.cbz')
    fs.writeFileSync(srcCbz, cbzBuf)
    const archivedCbz = path.join(filesDir, 'comic-1.cbz')
    const sha = await copyFileAndHashSha256(srcCbz, archivedCbz)
    assert.equal(sha.length, 64)

    const { manifest, coverBytes } = buildAndWriteCbzManifest(archivedCbz, 'comic-1', filesDir)
    assert.equal(manifest.pages.length, 2)
    assert.equal(manifest.chapters[0].title, '第2话')
    assert.equal(manifest.chapters[1].title, 'Ch10')
    assert.ok(coverBytes && coverBytes.equals(tinyPng))

    assert.equal(readCbzPageBytes(archivedCbz, manifest.pages[0]).equals(tinyPng), true)
    assert.equal(readCbzPageBytes(archivedCbz, manifest.pages[1]).equals(fakeWebp), true)

    // Delete comic.json -> auto rebuild
    fs.rmSync(path.join(filesDir, 'comic-1-assets', 'comic.json'))
    const rebuilt = readOrRebuildComicManifest('comic-1', 'files/comic-1.cbz', root, filesDir)
    assert.equal(rebuilt.pages.length, 2)

    // Reject fake RAR and encrypted archive
    const rarFile = path.join(filesDir, 'bad-rar.cbz')
    fs.writeFileSync(rarFile, Buffer.from('Rar!\x1a\x07\x00'))
    assert.throws(() => buildAndWriteCbzManifest(rarFile, 'bad-rar', filesDir), /RAR|ZIP/)

    const encFile = path.join(filesDir, 'enc.cbz')
    fs.writeFileSync(encFile, makeZip([{ name: '01.png', data: tinyPng, flags: 0x0001 }]))
    assert.throws(() => buildAndWriteCbzManifest(encFile, 'enc', filesDir), /加密/)

    // Folder comic detection & archiving + deletion cleanup
    const imgFolder = path.join(root, 'MyManga')
    fs.mkdirSync(path.join(imgFolder, 'Vol.1'), { recursive: true })
    fs.writeFileSync(path.join(imgFolder, 'Vol.1', '01.png'), tinyPng)
    fs.writeFileSync(path.join(imgFolder, 'Vol.1', '02.webp'), fakeWebp)
    assert.equal(isComicImageDirectory(imgFolder), true)

    const mixedFolder = path.join(root, 'Mixed')
    fs.mkdirSync(mixedFolder, { recursive: true })
    fs.writeFileSync(path.join(mixedFolder, '01.png'), tinyPng)
    fs.writeFileSync(path.join(mixedFolder, 'readme.md'), '# doc')
    assert.equal(isComicImageDirectory(mixedFolder), false)

    const folderRes = archiveComicFolder(imgFolder, 'comic-2', filesDir)
    assert.equal(folderRes.manifest.sourceKind, 'folder')
    assert.equal(folderRes.manifest.pages.length, 2)
    assert.equal(fs.existsSync(path.join(filesDir, 'comic-2-assets', folderRes.manifest.pages[0].locator.relPath)), true)

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    db.insertDocument({ id: 'comic-2', title: 'MyManga', format: 'comic', filePath: 'files/comic-2-assets/comic.json', fileHash: folderRes.fileHash })
    const exported = formatNotesAsMarkdown(
      { id: 'comic-2', title: 'MyManga', format: 'comic', filePath: 'files/comic-2-assets/comic.json', fileHash: folderRes.fileHash, outlineMd: null, lastScrollPos: 0, lastPdfPage: 1, readingPercent: 0, isFavorite: false, lastOpenedAt: null, createdAt: 1, updatedAt: 1 },
      [{ id: 'n1', docId: 'comic-2', quote: '台词', contentMd: '笔记', highlightColor: 'amber', markStyle: 'highlight', anchor: { kind: 'comic', pageNumber: 2, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }] }, createdAt: 1, updatedAt: 1 }]
    )
    assert.ok(exported.includes('第 2 页 · 漫画批注'))
    db.deleteDocument('comic-2')
    assert.equal(fs.existsSync(path.join(filesDir, 'comic-2-assets')), false)
    db.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/comic.test.mjs`
Expected: FAIL on missing `src/main/comicArchive.ts`.

- [ ] **Step 3: Implement `src/main/comicArchive.ts`, update `src/main/index.ts`, `src/main/ipc.ts`, `src/preload/index.ts`, and `src/main/exporter.ts`**

Create `src/main/comicArchive.ts`:
```ts
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { buildComicStructure, compareComicPaths, guessComicMime, isSafeComicEntryPath, normalizeComicPath } from '../shared/comicSort'
import { decodeTextBytes } from '../shared/textEncoding'
import { COMIC_ARCHIVE_VERSION } from '../shared/types'
import type { ComicManifest, ComicPage } from '../shared/types'

export const MAX_COMIC_PAGE_BYTES = 30 * 1024 * 1024
export const MAX_COMIC_PAGES = 5000
export const MAX_COMIC_TOTAL_BYTES = 2 * 1024 * 1024 * 1024

interface ZipCdEntry {
  relPath: string
  mime: string
  localOffset: number
  compressedSize: number
  uncompressedSize: number
  method: 0 | 8
}

function decodeZipName(nameBuf: Buffer, flags: number): string {
  if ((flags & 0x0800) !== 0) return nameBuf.toString('utf8')
  const utf8 = nameBuf.toString('utf8')
  if (!utf8.includes('\ufffd')) return utf8
  return decodeTextBytes(nameBuf).text
}

function readZipLocalPayload(fd: number, localOffset: number, compressedSize: number, method: number): Buffer {
  const lh = Buffer.alloc(30)
  const lhRead = fs.readSync(fd, lh, 0, 30, localOffset)
  if (lhRead < 30 || lh.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('漫画压缩包内部文件头已损坏')
  }
  const nameLen = lh.readUInt16LE(26)
  const extraLen = lh.readUInt16LE(28)
  const dataOffset = localOffset + 30 + nameLen + extraLen
  const compressed = Buffer.alloc(compressedSize)
  let totalRead = 0
  while (totalRead < compressedSize) {
    const n = fs.readSync(fd, compressed, totalRead, compressedSize - totalRead, dataOffset + totalRead)
    if (n <= 0) break
    totalRead += n
  }
  if (totalRead < compressedSize) {
    throw new Error('漫画压缩包数据不完整')
  }
  if (method === 0) return compressed
  if (method === 8) return zlib.inflateRawSync(compressed)
  throw new Error(`不支持的 ZIP 压缩算法 (${method})`)
}

export function copyFileAndHashSha256(srcPath: string, destPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    const hash = crypto.createHash('sha256')
    const rs = fs.createReadStream(srcPath)
    const ws = fs.createWriteStream(destPath)
    let settled = false
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      rs.destroy()
      ws.destroy()
      fs.rmSync(destPath, { force: true })
      reject(err instanceof Error ? err : new Error(String(err)))
    }
    rs.on('data', (chunk) => hash.update(chunk))
    rs.on('error', fail)
    ws.on('error', fail)
    ws.on('finish', () => {
      if (settled) return
      settled = true
      resolve(hash.digest('hex'))
    })
    rs.pipe(ws)
  })
}

export function parseCbzEntries(cbzAbsPath: string): ZipCdEntry[] {
  const stat = fs.statSync(cbzAbsPath)
  const fd = fs.openSync(cbzAbsPath, 'r')
  try {
    if (stat.size < 22) {
      throw new Error('无效的漫画包：文件过小')
    }
    const head = Buffer.alloc(Math.min(8, stat.size))
    fs.readSync(fd, head, 0, head.length, 0)
    if (head.slice(0, 4).toString('latin1') === 'Rar!' || head.slice(0, 2).toString('latin1') === '7z') {
      throw new Error('暂不支持 RAR/7z（包括改后缀的 .cbz），请转换为标准 ZIP/CBZ 后导入。')
    }
    if (head.readUInt32LE(0) !== 0x04034b50 && head.readUInt32LE(0) !== 0x06054b50) {
      throw new Error('无效的漫画压缩包：文件头不是标准 ZIP 格式。')
    }

    const tailSize = Math.min(stat.size, 65536 + 22)
    const tailOffset = stat.size - tailSize
    const tail = Buffer.alloc(tailSize)
    fs.readSync(fd, tail, 0, tailSize, tailOffset)

    let eocdPos = -1
    for (let i = tailSize - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocdPos = i
        break
      }
    }
    if (eocdPos < 0) {
      throw new Error('无效的漫画包：找不到 ZIP 中央目录。')
    }

    const cdCount = tail.readUInt16LE(eocdPos + 10)
    const cdSize = tail.readUInt32LE(eocdPos + 12)
    const cdOffset = tail.readUInt32LE(eocdPos + 16)
    if (cdOffset + cdSize > stat.size) {
      throw new Error('漫画压缩包中央目录偏移异常。')
    }
    const cdBuf = Buffer.alloc(cdSize)
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset)

    const images: ZipCdEntry[] = []
    let pos = 0
    let totalBytes = 0
    for (let e = 0; e < cdCount && pos + 46 <= cdBuf.length; e++) {
      if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break
      const flags = cdBuf.readUInt16LE(pos + 8)
      const method = cdBuf.readUInt16LE(pos + 10)
      const compressedSize = cdBuf.readUInt32LE(pos + 20)
      const uncompressedSize = cdBuf.readUInt32LE(pos + 24)
      const nameLen = cdBuf.readUInt16LE(pos + 28)
      const extraLen = cdBuf.readUInt16LE(pos + 30)
      const commentLen = cdBuf.readUInt16LE(pos + 32)
      const localOffset = cdBuf.readUInt32LE(pos + 42)
      const nameBuf = cdBuf.subarray(pos + 46, pos + 46 + nameLen)
      pos += 46 + nameLen + extraLen + commentLen

      if ((flags & 0x0001) !== 0) {
        throw new Error('暂不支持加密的漫画压缩包，请解密后导入。')
      }
      const rawName = decodeZipName(nameBuf, flags)
      if (!isSafeComicEntryPath(rawName)) continue
      const mime = guessComicMime(rawName)
      if (!mime) continue
      if (method !== 0 && method !== 8) continue
      if (uncompressedSize > MAX_COMIC_PAGE_BYTES) {
        throw new Error(`单页图片体积超过限制（30MB）：${rawName}`)
      }
      totalBytes += uncompressedSize
      if (totalBytes > MAX_COMIC_TOTAL_BYTES) {
        throw new Error('漫画压缩包总解压体积超出安全上限（2GB）。')
      }
      images.push({
        relPath: normalizeComicPath(rawName),
        mime,
        localOffset,
        compressedSize,
        uncompressedSize,
        method: method === 8 ? 8 : 0
      })
      if (images.length > MAX_COMIC_PAGES) {
        throw new Error('漫画总页数超出上限（5000 页）。')
      }
    }
    if (images.length === 0) {
      throw new Error('漫画包内未找到任何可读取的图片文件。')
    }
    return images
  } finally {
    fs.closeSync(fd)
  }
}

export function buildAndWriteCbzManifest(
  cbzAbsPath: string,
  docId: string,
  filesDir: string
): { manifest: ComicManifest; coverBytes: Buffer | null } {
  const rawEntries = parseCbzEntries(cbzAbsPath)
  const { chapters, pages } = buildComicStructure(rawEntries, (entry) => ({
    kind: 'zip',
    entryName: entry.relPath,
    localOffset: entry.localOffset,
    compressedSize: entry.compressedSize,
    uncompressedSize: entry.uncompressedSize,
    method: entry.method
  }))
  const manifest: ComicManifest = {
    v: COMIC_ARCHIVE_VERSION,
    sourceKind: 'cbz',
    chapters,
    pages
  }
  const assetsDir = path.join(filesDir, `${docId}-assets`)
  fs.mkdirSync(assetsDir, { recursive: true })
  fs.writeFileSync(path.join(assetsDir, 'comic.json'), JSON.stringify(manifest), 'utf8')

  let coverBytes: Buffer | null = null
  if (pages.length > 0) {
    try {
      coverBytes = readCbzPageBytes(cbzAbsPath, pages[0])
    } catch {
      coverBytes = null
    }
  }
  return { manifest, coverBytes }
}

export function readCbzPageBytes(cbzAbsPath: string, page: ComicPage): Buffer {
  if (page.locator.kind !== 'zip') {
    throw new Error('非 ZIP 页定位器')
  }
  const fd = fs.openSync(cbzAbsPath, 'r')
  try {
    return readZipLocalPayload(
      fd,
      page.locator.localOffset,
      page.locator.compressedSize,
      page.locator.method
    )
  } finally {
    fs.closeSync(fd)
  }
}

const DOC_FILE_EXTS = new Set(['.pdf', '.md', '.markdown', '.docx', '.txt', '.epub'])

function scanComicDirectory(dirPath: string): {
  images: Array<{ absPath: string; relPath: string; mime: string; size: number }>
  hasDocs: boolean
} {
  const images: Array<{ absPath: string; relPath: string; mime: string; size: number }> = []
  let hasDocs = false
  const visit = (currentDir: string, prefix: string, depth: number): void => {
    if (depth > 2) return
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue
      const full = path.join(currentDir, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        visit(full, rel, depth + 1)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (DOC_FILE_EXTS.has(ext)) {
          hasDocs = true
        } else if (isSafeComicEntryPath(rel)) {
          const mime = guessComicMime(rel)
          if (mime) {
            const st = fs.statSync(full)
            if (st.size > 0 && st.size <= MAX_COMIC_PAGE_BYTES) {
              images.push({ absPath: full, relPath: normalizeComicPath(rel), mime, size: st.size })
            }
          }
        }
      }
    }
  }
  if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
    visit(dirPath, '', 0)
  }
  return { images, hasDocs }
}

export function isComicImageDirectory(dirPath: string): boolean {
  const { images, hasDocs } = scanComicDirectory(dirPath)
  return images.length > 0 && !hasDocs
}

export function computeFolderComicHash(
  entries: Array<{ absPath: string; relPath: string; size: number }>
): string {
  const hash = crypto.createHash('sha256')
  hash.update('comic-folder-v1\n')
  for (const e of entries) {
    hash.update(`${e.relPath}:${e.size}\n`)
  }
  const sampleEdge = (absPath: string, size: number) => {
    const fd = fs.openSync(absPath, 'r')
    try {
      const head = Buffer.alloc(Math.min(4096, size))
      fs.readSync(fd, head, 0, head.length, 0)
      hash.update(head)
      if (size > 4096) {
        const tailLen = Math.min(4096, size - 4096)
        const tail = Buffer.alloc(tailLen)
        fs.readSync(fd, tail, 0, tailLen, size - tailLen)
        hash.update(tail)
      }
    } finally {
      fs.closeSync(fd)
    }
  }
  if (entries.length > 0) sampleEdge(entries[0].absPath, entries[0].size)
  if (entries.length > 1) {
    const last = entries[entries.length - 1]
    sampleEdge(last.absPath, last.size)
  }
  return hash.digest('hex')
}

export function archiveComicFolder(
  folderPath: string,
  docId: string,
  filesDir: string
): { manifest: ComicManifest; coverBytes: Buffer | null; fileHash: string } {
  const { images } = scanComicDirectory(folderPath)
  if (images.length === 0) {
    throw new Error('所选文件夹内未找到可用图片文件。')
  }
  if (images.length > MAX_COMIC_PAGES) {
    throw new Error('漫画文件夹图片数量超出上限（5000 页）。')
  }

  const assetsDir = path.join(filesDir, `${docId}-assets`)
  const pagesDir = path.join(assetsDir, 'pages')
  fs.mkdirSync(pagesDir, { recursive: true })

  const { chapters, pages } = buildComicStructure(images, (entry, pageIdx) => {
    const ext = path.extname(entry.relPath).toLowerCase() || '.jpg'
    const storedName = `${String(pageIdx).padStart(4, '0')}${ext}`
    const relPath = `pages/${storedName}`
    fs.copyFileSync(entry.absPath, path.join(assetsDir, relPath))
    return { kind: 'file', relPath }
  })

  const sortedOriginals = [...images].sort((a, b) => compareComicPaths(a.relPath, b.relPath))
  const fileHash = computeFolderComicHash(sortedOriginals)
  const manifest: ComicManifest = {
    v: COMIC_ARCHIVE_VERSION,
    sourceKind: 'folder',
    chapters,
    pages
  }
  fs.writeFileSync(path.join(assetsDir, 'comic.json'), JSON.stringify(manifest), 'utf8')

  let coverBytes: Buffer | null = null
  if (pages.length > 0 && pages[0].locator.kind === 'file') {
    try {
      coverBytes = fs.readFileSync(path.join(assetsDir, pages[0].locator.relPath))
    } catch {
      coverBytes = null
    }
  }
  return { manifest, coverBytes, fileHash }
}

export function readOrRebuildComicManifest(
  docId: string,
  docFilePath: string | null,
  rootDir: string,
  filesDir: string
): ComicManifest {
  const manifestPath = path.join(filesDir, `${docId}-assets`, 'comic.json')
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ComicManifest
      if (parsed && parsed.v === COMIC_ARCHIVE_VERSION && Array.isArray(parsed.pages)) {
        return parsed
      }
    } catch {
      // Rebuild below when .cbz exists
    }
  }
  if (docFilePath) {
    const absCbz = path.isAbsolute(docFilePath) ? docFilePath : path.join(rootDir, docFilePath)
    if (absCbz.toLowerCase().endsWith('.cbz') && fs.existsSync(absCbz)) {
      return buildAndWriteCbzManifest(absCbz, docId, filesDir).manifest
    }
  }
  throw new Error('漫画索引已损坏或原始文件丢失。')
}

export class ComicManifestCache {
  private readonly cache = new Map<string, ComicManifest>()
  constructor(private readonly maxEntries = 8) {}

  get(docId: string, docFilePath: string | null, rootDir: string, filesDir: string): ComicManifest {
    const hit = this.cache.get(docId)
    if (hit) {
      this.cache.delete(docId)
      this.cache.set(docId, hit)
      return hit
    }
    const loaded = readOrRebuildComicManifest(docId, docFilePath, rootDir, filesDir)
    this.cache.set(docId, loaded)
    if (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value
      if (oldest) this.cache.delete(oldest)
    }
    return loaded
  }

  invalidate(docId: string): void {
    this.cache.delete(docId)
  }
}
```

Now also wire:
1. `src/main/index.ts`:
   - Add `.cbz` to `SUPPORTED_EXTS`:
     `const SUPPORTED_EXTS = new Set(['.pdf', '.md', '.markdown', '.docx', '.txt', '.epub', '.cbz'])`
   - Import `ComicManifestCache`, `readCbzPageBytes` from `./comicArchive`.
   - Instantiate `const comicCache = new ComicManifestCache(8)` above `protocol.handle('moonbeam-asset', ...)`.
   - Inside `protocol.handle('moonbeam-asset', ...)`, right after `const rel = decodeURIComponent(...)` and BEFORE generic `abs = path.resolve(...)`:
     ```ts
     const comicMatch = /^files\/comic\/([^/]+)\/(\d+)$/.exec(rel)
     if (comicMatch && dbInstance) {
       const docId = comicMatch[1]
       const pageNum = Number(comicMatch[2])
       if (!docId || docId.includes('..') || !Number.isInteger(pageNum) || pageNum < 1) {
         return new Response('Bad Request', { status: 400 })
       }
       const doc = dbInstance.getDocument(docId)
       if (!doc || doc.format !== 'comic') {
         return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
       }
       const manifest = comicCache.get(docId, doc.filePath, paths.rootDir, paths.filesDir)
       const page = manifest.pages.find((p) => p.index === pageNum)
       if (!page) {
         return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
       }
       if (page.locator.kind === 'zip') {
         const absCbz = doc.filePath
           ? (path.isAbsolute(doc.filePath) ? doc.filePath : path.join(paths.rootDir, doc.filePath))
           : path.join(paths.filesDir, `${docId}.cbz`)
         if (!isAllowedMoonbeamAssetPath(absCbz, paths.capturesDir, paths.filesDir) || !fs.existsSync(absCbz)) {
           return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
         }
         const bytes = readCbzPageBytes(absCbz, page)
         return new Response(new Uint8Array(bytes), {
           status: 200,
           headers: {
             'Content-Type': page.mime,
             'Cache-Control': 'public, max-age=31536000, immutable',
             'X-Content-Type-Options': 'nosniff'
           }
         })
       }
       if (page.locator.kind === 'file') {
         const comicPagesDir = path.join(paths.filesDir, `${docId}-assets`, 'pages')
         const pageAbs = path.resolve(paths.filesDir, `${docId}-assets`, page.locator.relPath)
         const relToPages = path.relative(comicPagesDir, pageAbs)
         if (relToPages.startsWith('..') || path.isAbsolute(relToPages) || !fs.existsSync(pageAbs)) {
           return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
         }
         return net.fetch(pathToFileURL(pageAbs).toString())
       }
       return new Response('Not Implemented', { status: 501 })
     }
     ```
2. `src/main/ipc.ts`:
   - Add `.cbz` to `SUPPORTED_EXTENSIONS` and update `extToFormat`:
     `case '.cbz': return 'comic'`
   - Add folder import helper `importComicFolderPath(folderPath, db, paths)` using `archiveComicFolder` + `convertImageCoverToPng` + dedupe via `db.findDocumentByHash(fileHash)`.
   - In `importLocalFiles`:
     - Handle directories before `collectFilesRecursively`: if `isComicImageDirectory(target)` is true, route that directory to `importComicFolderPath` (and record imported/skipped); also keep `.cbz` handling via streaming `await copyFileAndHashSha256(...)` + `buildAndWriteCbzManifest(...)` + `convertImageCoverToPng(coverBytes)`. *(Note: make `importLocalFiles` `async` returning `Promise<ImportResult>`, matching `BanduApi.importDocuments` / `importPaths` which already return `Promise<ImportResult>`! Update callers in `src/main/index.ts` where `await importLocalFiles(...)` can be awaited on pending external files.)*
     - Also allow `.zip` files when explicitly imported via `doc:import-comic-folder`? No — in `doc:import-dialog` add `{ name: '漫画压缩包 (CBZ)', extensions: ['cbz'] }` and update `extToFormat` for `.cbz` and `.zip`? Wait: handle `.zip` safely ONLY in `extToFormat`? Checking `.zip` in `SUPPORTED_EXTENSIONS` (`case '.cbz': case '.zip': return 'comic'`): if a user imports any `.zip`, `buildAndWriteCbzManifest` validates whether it contains comic images and throws `"漫画包内未找到任何可读取的图片文件。"` with clean rollback if it's a random zip! That cleanly supports both `.cbz` and `.zip` as specified.
   - Register IPC handlers:
     - `ipcMain.handle('doc:import-comic-folder', async () => ...)` (`dialog.showOpenDialog({ properties: ['openDirectory', 'multiSelections'] })` and call `importComicFolderPath` for each selected folder).
     - `ipcMain.handle('doc:read-comic-manifest', (_e, docId: string) => { const doc = db.getDocument(docId); if (!doc || doc.format !== 'comic') throw new Error('漫画不存在'); return readOrRebuildComicManifest(docId, doc.filePath, paths.rootDir, paths.filesDir) })`.
3. `src/preload/index.ts`:
   ```ts
   importComicFolder: () => ipcRenderer.invoke('doc:import-comic-folder'),
   readComicManifest: (docId: string) => ipcRenderer.invoke('doc:read-comic-manifest', docId),
   ```
4. `src/main/exporter.ts`:
   ```ts
   if (note.anchor?.kind === 'pdf') {
     locParts.push(`第 ${note.anchor.pageNumber} 页`)
   } else if (note.anchor?.kind === 'comic') {
     locParts.push(`第 ${note.anchor.pageNumber} 页 · 漫画批注`)
   }
   ```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/comic.test.mjs && npm run typecheck`
Expected: PASS (`3/3` in `tests/comic.test.mjs`) and `typecheck` passes (once Task 4 & 5 update `App.tsx`/`formatLabels.ts` for exhaustive `DocFormat` switches — wait: `formatLabels.ts` has `satisfies Record<DocFormat, string>`, so wait until Task 4/5 or add `comic` to `formatLabels.ts` / `MobileBookshelf.tsx` cleanly in Step 3 or Task 5! Actually in Task 3 check only `tsc --noEmit -p tsconfig.node.json` since `formatLabels.ts` is checked by `tsconfig.web.json`).
Run: `npx tsc --noEmit -p tsconfig.node.json && node --test tests/comic.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/comicArchive.ts src/main/index.ts src/main/ipc.ts src/preload/index.ts src/main/exporter.ts tests/comic.test.mjs
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "feat(comic): add desktop CBZ/folder archiving, moonbeam-asset streaming, and IPC handlers"
```

---

### Task 4: Desktop `ComicReader` Component, Styles & Comic Vision Prompt

**Files:**
- Create: `src/renderer/src/components/ComicReader.tsx`
- Create: `src/renderer/src/styles/comic.css`
- Modify: `src/renderer/src/engine/prompts.ts:71-106`
- Modify: `src/renderer/src/main.tsx` (import `./styles/comic.css`)

**Interfaces:**
- Consumes (`src/shared/types.ts`, `src/shared/comicLayout.ts`, `src/renderer/src/engine/comicPrefs.ts`):
  - `ComicManifest`, `ComicViewPrefs`, `DocumentAnchor`, `NoteRecord`, `SelectionPayload`
  - `buildComicSpreads`, `stepComicSpread`, `findSpreadIndexForPage`
  - `resolveComicPrefs`, `saveComicPrefs`
  - `window.api.readComicManifest`, `window.api.saveCapture`
- Produces:
  - `ComicReaderProps`:
    ```ts
    export interface ComicReaderProps {
      docId: string
      initialPage: number
      initialScrollPos: number
      notes: NoteRecord[]
      captureMode: boolean
      prefsNonce?: number
      prefs: ComicViewPrefs | null
      onPrefsInit: (prefs: ComicViewPrefs) => void
      onManifestLoaded: (manifest: ComicManifest) => void
      onPageChange: (page: number, totalPages: number) => void
      onSaveScroll: (payload: { scrollPos: number; pdfPage: number; readingPercent: number }) => void
      onCancelCapture: () => void
      onCreateSelection: (sel: SelectionPayload) => void
      onHoverNote: (note: NoteRecord, rect: DOMRect) => void
      onLeaveNote: () => void
      jumpTarget: { noteId: string; anchor: Extract<DocumentAnchor, { kind: 'comic' }>; nonce: number } | null
      pageJumpRequest: { page: number; nonce: number } | null
      onToggleChrome?: () => void
    }
    ```
  - `buildVisionTranslateMessages(docTitle: string, customPrompts?: Partial<CustomPrompts>, format?: DocFormat): Array<{ role: 'system' | 'user'; content: string }>` in `src/renderer/src/engine/prompts.ts`.

- [ ] **Step 1: Write `buildVisionTranslateMessages` update in `src/renderer/src/engine/prompts.ts`**

Update `buildVisionTranslateMessages` signature and comic branch:
```ts
export function buildVisionTranslateMessages(
  docTitle: string,
  customPrompts?: Partial<CustomPrompts>,
  format?: DocFormat
): Array<{ role: 'system' | 'user'; content: string }> {
  const translateStyle = customPrompts?.translate?.trim()
  const styleHint = translateStyle ? `\n附加翻译要求：${translateStyle}` : ''
  if (format === 'comic') {
    return [
      {
        role: 'system',
        content: `你是一位精通漫画汉化与台词润色的双语翻译助手。请识别截图中的所有对白气泡、旁白与拟声词，按自然阅读顺序分段译成生动、口语化的中文（如含双关或文化梗可附简短注释）。${styleHint}`
      },
      {
        role: 'user',
        content: `请识别并翻译这张来自漫画《${docTitle}》截图中的对白、旁白与文字内容：`
      }
    ]
  }
  return [
    {
      role: 'system',
      content: `你是一位精确的学术双语翻译助手。请识别图片中的所有外文段落、标题和公式，准确翻译为流畅中文，保留专业术语并附英文原文；独立数学公式使用 LaTeX。${styleHint}`
    },
    {
      role: 'user',
      content: `请识别并翻译这张来自《${docTitle}》截图中的内容（包含公式和正文）：`
    }
  ]
}
```

- [ ] **Step 2: Create `src/renderer/src/styles/comic.css` and import it in `src/renderer/src/main.tsx`**

Create `src/renderer/src/styles/comic.css`:
```css
.comic-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--bg-app);
  user-select: none;
  outline: none;
}

.comic-stage.is-strip-mode {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.comic-strip-stack {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  gap: 0;
  padding: 0;
}

.comic-page-frame {
  position: relative;
  display: flex;
  justify-content: center;
  align-items: center;
  line-height: 0;
}

.comic-page-frame img {
  display: block;
  max-width: 100%;
  height: auto;
  user-select: none;
  -webkit-user-drag: none;
}

.comic-spread-stage {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 16px 58px;
  box-sizing: border-box;
}

.comic-spread-pair {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0;
  box-shadow: var(--shadow-paper);
}

.comic-page-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: var(--ui-text-13);
  background: color-mix(in srgb, var(--bg-elevated) 60%, transparent);
}

.comic-note-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.comic-note-box {
  position: absolute;
  border-radius: 4px;
  pointer-events: auto;
  cursor: pointer;
  border: 2px solid var(--note-color, #d97706);
  background: color-mix(in srgb, var(--note-color, #d97706) 18%, transparent);
}

.comic-note-box.is-flashing {
  animation: comic-note-flash 1.4s ease;
}

@keyframes comic-note-flash {
  0%, 100% { box-shadow: 0 0 0 0 transparent; }
  30% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--note-color, #d97706) 45%, transparent); }
}

.comic-capture-marquee {
  position: fixed;
  border: 2px dashed var(--accent);
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  pointer-events: none;
  z-index: 40;
}

.comic-bottom-scrubber {
  position: sticky;
  bottom: 12px;
  margin: 0 auto 12px;
  width: min(460px, calc(100% - 32px));
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 14px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-elevated) 92%, transparent);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-float);
  backdrop-filter: blur(8px);
  z-index: 15;
}

.comic-bottom-scrubber input[type='range'] {
  flex: 1;
}
```

- [ ] **Step 3: Create `src/renderer/src/components/ComicReader.tsx`**

Implement `ComicReader` covering:
- Loading `window.api.readComicManifest(docId)`, resolving initial `ComicViewPrefs` once first 3 page `<img>` elements report `naturalWidth` / `naturalHeight` (or immediately if stored prefs already exist), notifying `onManifestLoaded` & `onPrefsInit`.
- Strip mode (`prefs.mode === 'strip'`): virtualized window (`Math.abs(p.index - currentPage) <= 4`) using measured/stored aspect ratio for unmounted placeholders (`minHeight` calculated synchronously against current strip width), observing scroll to update `currentPage` and persist `saveScroll`, plus `scrollHeight` anchor compensation only when `stage.scrollTop > 2` and a page above viewport grows after image decode.
- Single/Double mode (`prefs.mode === 'single' | 'double'`): `buildComicSpreads(pagesWithMeasuredDims, prefs)` memoized, `fitMode: 'contain' | 'width'`, `Ctrl/⌘ + wheel` zoom (`0.5`–`3.0`), pan drag when zoomed > 1x, 3-zone click (left 30% `'left'`, right 30% `'right'`, center 40% `onToggleChrome`), keyboard `ArrowLeft`/`ArrowRight`/`PageUp`/`PageDown`/`Space`/`Shift+Space` calling `stepComicSpread`, and `2–3` page lookahead image preloader (`new Image().src = ...`).
- Scrubber slider with local draft value while dragging and 150ms debounce before committing page jump (preventing rapid-drag flicker).
- Natural-resolution region capture (`Alt + Drag` or `captureMode`): maps client drag box onto the target page `<img data-comic-page="...">` natural pixels (`Math.min(2048, naturalWidth)` long-edge cap on offscreen `<canvas>`), calls `window.api.saveCapture(dataUrl)` and emits `onCreateSelection({ kind: 'region-image', quote: '', surroundingExplain: '', surroundingTranslate: '', imagePath, anchor: { kind: 'comic', pageNumber, rects: [normRect] }, rect })`.
- Page-anchored `kind: 'comic'` notes overlay (`HIGHLIGHT_COLOR_MAP[note.highlightColor]`) with `onHoverNote` / `onLeaveNote` and `jumpTarget` jump + flash (`is-flashing`).
- Broken image placeholder with inline `"重试加载"` button per failed page (cache-busted retry query or re-render key without breaking neighboring pages).

- [ ] **Step 4: Run `npm run typecheck` check on `ComicReader.tsx` & `prompts.ts`**

Run: `npx tsc --noEmit -p tsconfig.web.json`
Expected: Only remaining `DocFormat` exhaustive switch errors in `App.tsx` / `formatLabels.ts` (fixed in Task 5), zero errors inside `ComicReader.tsx`, `comicPrefs.ts`, or `prompts.ts`.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/components/ComicReader.tsx src/renderer/src/styles/comic.css src/renderer/src/main.tsx src/renderer/src/engine/prompts.ts
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "feat(comic): add desktop ComicReader component and comic vision translate prompt"
```

---

### Task 5: Desktop UI Integration (Bookshelf, TopBar, App, Outline, Popover, RightDrawer)

**Files:**
- Modify: `src/renderer/src/engine/formatLabels.ts`
- Modify: `src/renderer/src/components/BookshelfControls.tsx`
- Modify: `src/renderer/src/components/Bookshelf.tsx`
- Modify: `src/renderer/src/components/TopBar.tsx`
- Modify: `src/renderer/src/components/SelectionPopover.tsx`
- Modify: `src/renderer/src/components/RightDrawer.tsx`
- Modify: `src/renderer/src/App.tsx`

**Interfaces:**
- Consumes: `ComicReader`, `ComicManifest`, `ComicViewPrefs`, `saveComicPrefs`, `window.api.importComicFolder`
- Produces: Complete Desktop comic UI integration where `Bookshelf` imports/filters/displays `'comic'`, `App.tsx` renders `<ComicReader>` for `activeDoc.format === 'comic'`, `TopBar.tsx` exposes strip/single/double, RTL/LTR, singleCover, fitMode, and capture controls, `SelectionPopover.tsx` forwards `docFormat`, and `RightDrawer.tsx` hides the full-text/retrieval toggle for comics.

- [ ] **Step 1: Update `formatLabels.ts`, `BookshelfControls.tsx`, and `Bookshelf.tsx`**

1. In `src/renderer/src/engine/formatLabels.ts`:
   ```ts
   export const formatLabels = {
     pdf: 'PDF',
     md: 'Markdown',
     docx: 'Word',
     txt: 'TXT',
     epub: 'EPUB',
     html: 'DocSite',
     comic: '漫画'
   } satisfies Record<DocFormat, string>
   ```
2. In `BookshelfControls.tsx` and `Bookshelf.tsx`:
   - Add `'comic'` filter chip (`漫画` / `CBZ`) alongside `EPUB` in format options.
   - Add a compact `"导入漫画目录"` button (`onImportComicFolder`) next to the `"导入文件"` button in `Bookshelf.tsx`.
   - Render fallback cover icon (`Image` / `BookOpen` from `lucide-react`) for `format === 'comic'` when `coverId` is missing.

- [ ] **Step 2: Update `TopBar.tsx`, `SelectionPopover.tsx`, `RightDrawer.tsx`, and `App.tsx`**

1. In `TopBar.tsx`:
   - Accept optional comic props (`comicPrefs`, `comicPage`, `comicTotalPages`, `onChangeComicPrefs`, `onComicCaptureToggle`, `comicCaptureActive`, `onZoomIn`, `onZoomOut`).
   - When `doc.format === 'comic'`, render compact controls:
     - Layout switcher (`条漫` / `单页` / `双页`)
     - When `mode !== 'strip'`: direction toggle (`日漫 RTL` / `LTR`), fit toggle (`适窗` / `适宽`), and when `mode === 'double'` a `单页封面` toggle
     - Page badge `第 X / Y 页` + `框选识别` toggle button
2. In `SelectionPopover.tsx`:
   - Accept optional `docFormat?: DocFormat` and pass it into `buildVisionTranslateMessages(docTitle, customPrompts, docFormat)` so comic captures use the dialogue-translation prompt.
3. In `RightDrawer.tsx`:
   - Compute `const isComicDoc = activeDoc?.format === 'comic'`.
   - Hide the `自动上下文 / 仅检索` toggle button when `isComicDoc` is true (keep `includeFullText` safely `false` for comic tutor calls), so AI Tutor focuses cleanly on attached captures, title, and chapter context without claiming full-text indexing.
4. In `App.tsx`:
   - When `activeDoc.format === 'comic'`, render `<ComicReader>` instead of `<FlowReader>`, wire `comicManifest` chapter items (`chapters.length > 1`) into `tocItems` so clicking a chapter in `LeftDrawer`/`ReaderOutline` sets `comicPageJump`, wire `onHoverNote` / `onLeaveNote` / `jumpTarget` (`anchor.kind === 'comic'`), and reset `comicPrefs` / `comicManifest` cleanly on document switch.

- [ ] **Step 3: Run Desktop typecheck and tests**

Run: `npx tsc --noEmit -p tsconfig.node.json && npx tsc --noEmit -p tsconfig.web.json && npm run build && node --test tests/comic.test.mjs`
Expected: PASS across node/web typecheck, Vite Electron production build, and comic tests.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/engine/formatLabels.ts src/renderer/src/components/BookshelfControls.tsx src/renderer/src/components/Bookshelf.tsx src/renderer/src/components/TopBar.tsx src/renderer/src/components/SelectionPopover.tsx src/renderer/src/components/RightDrawer.tsx src/renderer/src/App.tsx
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "feat(comic): integrate ComicReader, controls, bookshelf filter, and AI hooks into Desktop UI"
```

---

### Task 6: Android Native Comic Archive, Folder SAF Importer & Page Asset Streamer

**Files:**
- Create: `android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/MainActivity.kt`

**Interfaces:**
- Produces (`ComicArchive.kt`):
  - `object ComicArchive`:
    - `fun buildAndWriteCbzManifest(cbzFile: File, docId: String, filesDir: File): JSONObject`
    - `fun archiveSafFolder(context: Context, treeUri: Uri, docId: String, filesDir: File): Triple<JSONObject, ByteArray?, String>`
    - `fun readOrRebuildManifest(docId: String, relFilePath: String?, rootDir: File, filesDir: File): JSONObject`
    - `fun openZipEntryStream(cbzFile: File, entryName: String): InputStream` (via synchronized 4-slot LRU `ZipFile` pool + `closeAll()`)
    - `fun convertCoverToPng(imageBytes: ByteArray): ByteArray?`
- Produces (`MainActivity.kt` NativeBridge / intercept):
  - `shouldInterceptRequest`: `moonbeam-asset://files/comic/<docId>/<pageIndex>` -> `serveComicPage(docId, pageIndex)`
  - `OpenDocument` MIME/extension detection for `.cbz` / `.zip` -> `format = "comic"`
  - `OpenDocumentTree` (`pickComicFolderLauncher`) for `doc:import-comic-folder`
  - JS bridge actions: `"doc:import-comic-folder"`, `"doc:read-comic-manifest"`

- [ ] **Step 1: Create `android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt`**

Implement `ComicArchive.kt` with:
- Exact same image extension whitelist (`jpg`, `jpeg`, `png`, `webp`, `gif`, `avif`, `bmp`), `isSafeEntryPath`, numeric natural path comparison (`compareNaturalPaths`), single-entry max `30MB`, max `5000` pages, encryption bit check, and folder `SHA-256` computation (`"comic-folder-v1\n"` + sorted `relPath:size\n` + first/last image edge bytes).
- `buildAndWriteCbzManifest` using `java.util.zip.ZipFile`, producing `v = 1`, `sourceKind = "cbz"`, `chapters`, `pages` with `locator: { kind: "zip", entryName, localOffset: 0, compressedSize, uncompressedSize, method }` (Android uses `ZipFile.getInputStream(entry)` via `openZipEntryStream`), extracting only page 1 bytes for cover PNG (`BitmapFactory` downscaled to `480x640`), writing `files/<docId>-assets/comic.json`.
- `archiveSafFolder` traversing `DocumentFile.fromTreeUri` up to depth 2 (root + chapters), copying valid images to `files/<docId>-assets/pages/0001.<ext>` via `ContentResolver.openInputStream`, writing `comic.json`, and returning `(manifest, coverBytes, fileHash)`.
- `ZipFilePool` (synchronized `LinkedHashMap<String, ZipFile>` with `maxSize = 4`, closing evicted entries safely, plus `closeAll()` called from `MainActivity.onDestroy`).

- [ ] **Step 2: Wire `MainActivity.kt`**

In `MainActivity.kt`:
1. Register `chooseComicFolderLauncher = registerForActivityResult(ActivityResultContracts.OpenDocumentTree())` alongside existing `OpenDocument` launchers; on result invoke `handlePickedComicTree(uri)`.
2. In `detectImportFormat(fileName, mimeType)`: detect `.cbz` (or `.zip` containing comic images) -> `"comic" to ".cbz"`; in `handleImportUris`: stream copy `.cbz` into `files/<docId>.cbz` + compute SHA-256, call `ComicArchive.buildAndWriteCbzManifest`, extract cover via `ComicArchive.convertCoverToPng`, and roll back on error.
3. Add `"doc:import-comic-folder"` (launches `chooseComicFolderLauncher`) and `"doc:read-comic-manifest"` (runs on `ioExecutor` calling `ComicArchive.readOrRebuildManifest`) to `NativeBridge.postMessage` switch.
4. In `shouldInterceptRequest`: before generic `serveUserAsset`, match `^files/comic/([^/]+)/(\d+)$` and call `serveComicPage(docId, pageIndex)` returning `WebResourceResponse` with `Access-Control-Allow-Origin: *` and `Cache-Control: public, max-age=31536000, immutable`.
5. Call `ComicArchive.closeAll()` in `onDestroy()`.

- [ ] **Step 3: Commit Android native comic implementation**

```bash
git add android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt android/app/src/main/java/com/moonbeam/reader/MainActivity.kt
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "feat(android): add native ComicArchive CBZ/SAF folder import and page asset streaming"
```

---

### Task 7: Mobile Comic Reader, Native Bridge & Mobile Bookshelf Integration

**Files:**
- Modify: `src/mobile/nativeBridge.ts`
- Create: `src/mobile/components/MobileComicReader.tsx`
- Modify: `src/mobile/components/MobileReader.tsx`
- Modify: `src/mobile/components/MobileBookshelf.tsx`
- Modify: `src/mobile/components/MobileSelectionBar.tsx`
- Modify: `src/mobile/styles/mobile.css`

**Interfaces:**
- Consumes: `ComicManifest`, `ComicViewPrefs`, `buildComicSpreads`, `stepComicSpread`, `resolveComicPrefs`, `saveComicPrefs`, `window.api.readComicManifest`, `window.api.importComicFolder`
- Produces: Complete mobile comic reading, bookshelf, capture, and note anchoring parity across Android WebView.

- [ ] **Step 1: Update `src/mobile/nativeBridge.ts` and `src/mobile/components/MobileBookshelf.tsx`**

1. In `src/mobile/nativeBridge.ts`:
   ```ts
   importComicFolder: () => invokeNative<ImportResult>('doc:import-comic-folder'),
   readComicManifest: (docId: string) => invokeNative<ComicManifest>('doc:read-comic-manifest', [docId]),
   ```
2. In `src/mobile/components/MobileBookshelf.tsx`:
   - Add `{ value: 'comic', label: '漫画' }` to `FORMAT_CHOICES` and `comic: '漫画'` to `FORMAT_LABELS`.
   - Add an `"导入漫画文件夹"` option/button in the mobile import action bar calling `window.api.importComicFolder()`.

- [ ] **Step 2: Create `src/mobile/components/MobileComicReader.tsx` and update `mobile.css`**

Create `src/mobile/components/MobileComicReader.tsx` implementing:
- Responsive width observer: when viewport width `< 720`, effective mode passes `prefs.mode === 'double' ? 'single' : prefs.mode` into `buildComicSpreads` while preserving the saved `double` preference for landscape/tablet.
- Touch single/double mode: horizontal swipe gesture (only when `zoom === 1`), 3-zone tap (left/right page turn, center toggle immersive reader bars), pinch-to-zoom (`1x`–`3x`) and double-tap `1x ↔ 2x` zoom with pan.
- Virtualized strip mode (`±4` pages mounted around `currentPage`), gapless `0px` margin, debounced progress scrubber draft state (does not fight finger drag).
- Mobile region capture overlay (`captureMode` prop): drag rectangle over visible `<img>`, crop natural pixels on offscreen `<canvas>` (max `2048px`), call `window.api.saveCapture(dataUrl)` -> `onSelection({ kind: 'region-image', ..., anchor: { kind: 'comic', pageNumber, rects: [normRect] } })`.
- `kind: 'comic'` note box overlays (`onTapNote` + `jumpTarget` flash).

Add `.m-comic-*` rules to `src/mobile/styles/mobile.css`.

- [ ] **Step 3: Wire `MobileComicReader` into `MobileReader.tsx` & `MobileSelectionBar.tsx`**

1. In `src/mobile/components/MobileReader.tsx`:
   - Render `<MobileComicReader>` when `doc.format === 'comic'` (instead of `MobileFlowReader`).
   - Populate outline drawer from `comicManifest.chapters` when `chapters.length > 1`.
   - In the bottom/appearance sheet for `doc.format === 'comic'`, expose comic mode (`条漫` / `单页` / `双页`), direction (`RTL` / `LTR`), `单页封面`, `适应方式` (`适窗` / `适宽`), and `"框选识图"` toggle; hide irrelevant AI full-text/retrieval toggle inside AI chat for comics.
2. In `src/mobile/components/MobileSelectionBar.tsx`:
   - Accept optional `docFormat?: DocFormat` and forward it into `buildVisionTranslateMessages(docTitle, customPrompts, docFormat)`.

- [ ] **Step 4: Run `npm run typecheck` and `npm run build:mobile`**

Run: `npm run typecheck && npm run build:mobile`
Expected: PASS with zero TypeScript errors across `tsconfig.node.json`, `tsconfig.web.json`, `tsconfig.mobile.json`, and clean mobile bundle build.

- [ ] **Step 5: Commit**

```bash
git add src/mobile/nativeBridge.ts src/mobile/components/MobileComicReader.tsx src/mobile/components/MobileReader.tsx src/mobile/components/MobileBookshelf.tsx src/mobile/components/MobileSelectionBar.tsx src/mobile/styles/mobile.css
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "feat(mobile): add MobileComicReader, bookshelf integration, and comic capture support"
```

---

### Task 8: Cross-Platform Regression Tests & Full Build Verification

**Files:**
- Modify: `tests/comic.test.mjs`

- [ ] **Step 1: Add prompt, Desktop wiring, and Android parity checks to `tests/comic.test.mjs`**

```js
test('Comic vision prompt specialization, asset protocol wiring, and Android native parity', async () => {
  const server = await createModuleLoader()
  try {
    const { buildVisionTranslateMessages } = await server.ssrLoadModule('/src/renderer/src/engine/prompts.ts')
    const comicMsgs = buildVisionTranslateMessages('海贼王 Vol.1', undefined, 'comic')
    assert.ok(comicMsgs[0].content.includes('漫画') && !comicMsgs[0].content.includes('LaTeX'))
    const docMsgs = buildVisionTranslateMessages('Paper.pdf', undefined, 'pdf')
    assert.ok(docMsgs[0].content.includes('LaTeX'))
  } finally {
    await server.close()
  }

  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const mainTs = read('src/main/index.ts')
  assert.ok(mainTs.includes("'.cbz'") && mainTs.includes('^files\\/comic\\/([^/]+)\\/(\\d+)$'))

  const ipcTs = read('src/main/ipc.ts')
  assert.ok(ipcTs.includes("'doc:import-comic-folder'") && ipcTs.includes("'doc:read-comic-manifest'"))

  const preloadTs = read('src/preload/index.ts')
  assert.ok(preloadTs.includes('importComicFolder') && preloadTs.includes('readComicManifest'))

  const comicArchiveKt = read('android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt')
  assert.ok(comicArchiveKt.includes('fun buildAndWriteCbzManifest(') && comicArchiveKt.includes('fun archiveSafFolder('))

  const mainActKt = read('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt')
  assert.ok(mainActKt.includes('files/comic/') && mainActKt.includes('"doc:import-comic-folder"') && mainActKt.includes('OpenDocumentTree'))

  const bridgeTs = read('src/mobile/nativeBridge.ts')
  assert.ok(bridgeTs.includes("'doc:import-comic-folder'") && bridgeTs.includes("'doc:read-comic-manifest'"))
})
```

- [ ] **Step 2: Run full verification suite**

Run: `npm run typecheck && npm test && npm run build && npm run build:mobile`
Expected:
- `npm run typecheck` exits `0`
- `npm test` passes all tests in `tests/smoke.mjs`, `tests/docsite.test.mjs`, and `tests/comic.test.mjs` with `0` failures
- `npm run build` and `npm run build:mobile` both exit `0`
- Note: check `git status -sb` afterwards so build outputs remain gitignored and working tree stays clean.

- [ ] **Step 3: Commit final test additions**

```bash
git add tests/comic.test.mjs
GIT_AUTHOR_NAME="yelle233" GIT_AUTHOR_EMAIL="1376982098@qq.com" \
GIT_COMMITTER_NAME="yelle233" GIT_COMMITTER_EMAIL="1376982098@qq.com" \
git commit -m "test(comic): add cross-platform comic prompt, protocol, and Android parity checks"
```
