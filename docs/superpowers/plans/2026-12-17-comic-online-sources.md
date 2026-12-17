# MoonBeam Stage 2 Online Comic Sources Implementation Plan

> **For agentic workers:** Execute continuously via Subagent-Driven Development (SDD), committing only scoped task files as `yelle233 <1376982098@qq.com>` after each approved task and review cycle.

**Goal:** Add Stage 2 online comic sources (`comics:source` plugin ecosystem, built-in `comic-feed` & `opds-pse` protocols, SSRF-safe transport + encrypted per-source auth, lazy chapter expansion with note page remap, read-through & batch offline caching, sync, and Desktop + Android UI parity) onto branch `feat/comic` (already synced with `dev` v1.0.9 at `c3072c8`).

**Architecture:** Share all protocol parsing, manifest merging, lazy chapter remapping, and sandboxed adapter execution in zero-Node `src/shared/comics/`. Desktop executes via `src/main/comicRemoteService.ts` + `src/main/comicAuthStore.ts` + `siteConnection.ts`/`siteBrowser.ts`. Android mirrors the native boundary (`PluginStore.kt`, `SiteHttpClient.kt`, `ComicAuthStore.kt`, `ComicArchive.kt`, `MainActivity.kt`) driving `src/mobile/comics/androidComicService.ts` over RPCs.

---

## Global Constraints (Bind Every Task & Review)
- Stage 2 implements `comics:source` plugin sources plus built-in open standards (`builtin:comic-feed` and `builtin:opds-pse` for Komga/Kavita/Lanraragi); third-party manga site scrapers MUST NOT be hardcoded in the main repository.
- Security invariants: `http:`/`https:` URLs only; reuse `siteConnection` / `SiteHttpClient` SSRF guards (`explicitLanOrigin` allowed only when directly imported); **strip `Authorization` and `Cookie` on cross-origin redirects**; validate real image magic restricted to the 7 comic formats (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.avif`, `.bmp`); enforce `<= 30MB` per page, `<= 5000` total pages, `<= 2GB` total bytes; never decrypt or bypass CAPTCHA/Turnstile challenges (surface `ERR_CHALLENGE_REQUIRED`); never return plaintext auth secrets to renderer/WebView.
- Preserve Stage 1 `comic.json` `v: 1` compatibility for all local CBZ/folder comics; preserve existing `doc:delete` cleanup and `Access-Control-Allow-Origin: *` on `moonbeam-asset://files/comic/<docId>/<pageNum>`.
- Do NOT merge into `dev` or push; keep all Stage 2 commits on `feat/comic`.
- Final verification gates MUST ALL exit `0`: `npm run typecheck`, `npm test`, `npm run build`, `npm run build:mobile`, and offline `gradle -p android :app:assembleDebug --offline`.

---

## Task 1: Shared Types, `comics:source` Permission & Online `ComicManifest` Schema

**Model:** `flash` (impl + review)
**Files:**
- Modify: `src/shared/plugins.ts`
- Modify: `src/shared/types.ts`
- Modify: `package.json`
- Create: `tests/comicSources.test.mjs`

**Requirements:**
1. In `src/shared/plugins.ts`:
   - Extend `PluginPermission` union & `PLUGIN_PERMISSION_META` with `'comics:source'` (`label: '在线漫画图源扩展'`, clear description mentioning `adapter.js` sandbox & auth isolation).
   - Export `ComicSourceAuthField`, `ComicSourceProfile`, and helper `validateComicSourceProfile(raw)` matching `validateSiteProfile` (`id` regex `^[a-z0-9][a-z0-9._-]{1,62}$`, non-empty `urlPatterns` valid regex strings `<= 16`, `adapter` relative `.js` path).
2. In `src/shared/types.ts`:
   - Add `comicSources?: string[]` to `PluginManifest`.
   - Extend `ComicChapter` with `remoteId?: string`, `sourceUrl?: string`, `updatedAt?: number`, `pagesLoaded?: boolean`, `cachedCount?: number`.
   - Extend `ComicPageLocator` `remote` branch to `{ kind: 'remote'; url: string; headers?: Record<string, string>; cachedFile?: string; mime?: string; byteSize?: number; cacheKey?: string }`.
   - Extend `ComicManifest.sourceMeta` with `author?: string`, `description?: string`, `coverUrl?: string`, `newChapterCount?: number`, `etag?: string`, `headers?: Record<string, string>`.
   - Extend `DocumentAnchor` `'comic'` variant with `chapterId?: string`.
   - Export Stage 2 interfaces:
     - `ComicSourceSummary` (`id`, `name`, `builtin`, `pluginId?`, `authFields: ComicSourceAuthField[]`, `urlPatterns: string[]`)
     - `ComicSourceAuthMeta` (`sourceId`, `configuredKeys: string[]`)
     - `ComicImportUrlResult` (`doc: DocumentRecord`, `manifest: ComicManifest`, `sourceName: string`)
     - `ComicSyncResult` (`docId: string`, `manifest: ComicManifest`, `addedChapters: number`, `totalChapters: number`)
     - `ComicChapterPagesResult` (`manifest: ComicManifest`, `chapter: ComicChapter`, `pageRemap: Record<number, number>`)
     - `ComicCacheProgressEvent` (`docId: string`, `phase: 'expanding' | 'downloading' | 'done' | 'cancelled' | 'error'`, `chapterId?: string`, `completedPages: number`, `totalPages: number`, `failedPages: number`, `error?: string`)
     - `ComicCacheResult` (`docId: string`, `cached: number`, `failed: number`, `cancelled: boolean`, `manifest: ComicManifest`)
     - `ComicCacheStats` (`docId: string`, `totalPages: number`, `loadedPages: number`, `cachedPages: number`, `cachedBytes: number`)
   - Add to `BanduApi`:
     - `listComicSources: () => Promise<ComicSourceSummary[]>`
     - `getComicSourceAuthMeta: (sourceId: string) => Promise<ComicSourceAuthMeta>`
     - `saveComicSourceAuth: (sourceId: string, values: Record<string, string>) => Promise<ComicSourceAuthMeta>`
     - `importComicUrl: (url: string, sourceId?: string) => Promise<ComicImportUrlResult>`
     - `syncComicSource: (docId: string) => Promise<ComicSyncResult>`
     - `ensureComicChapterPages: (docId: string, chapterId: string) => Promise<ComicChapterPagesResult>`
     - `downloadComicChapters: (docId: string, chapterIds?: string[]) => Promise<ComicCacheResult>`
     - `cancelComicDownload: (docId: string) => Promise<void>`
     - `clearComicCache: (docId: string) => Promise<ComicCacheStats>`
     - `getComicCacheStats: (docId: string) => Promise<ComicCacheStats>`
     - `onComicCacheProgress: (callback: (event: ComicCacheProgressEvent) => void) => () => void`
3. Update `package.json` `"test"` script to include `tests/comicSources.test.mjs`, and write TDD tests verifying `ALL_PLUGIN_PERMISSIONS.has('comics:source')`, `validateComicSourceProfile`, and backward compatibility.
4. **Verify**: `node --test tests/comicSources.test.mjs` and `npm test` (downstream `preload`/`nativeBridge` exhaustive `BanduApi` type errors wait for Tasks 3 & 6).
5. **Commit**: `feat(comic): add Stage 2 online comic types, comics:source permission, and BanduApi contracts`

---

## Task 2: Platform-Agnostic Comic Source Engine (`src/shared/comics/`)

**Model:** `inherit` (impl + review)
**Files:**
- Create: `src/shared/comics/types.ts`
- Create: `src/shared/comics/builtinSources.ts`
- Create: `src/shared/comics/pluginSource.ts`
- Create: `src/shared/comics/manifestMerge.ts`
- Create: `src/shared/comics/sourceRegistry.ts`
- Modify: `tests/comicSources.test.mjs`

**Requirements:**
1. **`src/shared/comics/types.ts`**: Define `ComicSourceErrorCode` (`'ERR_CHALLENGE_REQUIRED' | 'ERR_AUTH_REQUIRED' | 'ERR_NOT_SUPPORTED' | 'ERR_OUT_OF_SCOPE' | 'ERR_LIMIT_EXCEEDED' | 'ERR_HTTP' | 'ECANCELED'`), `ComicSourceError`, `ComicHttpRequest`, `ComicHttpResponse`, `ComicHttpClient`, `ComicRemotePageInput`, `ComicChapterInput`, `ComicSeriesPayload`, `ComicSourceContext`, `ComicSourceAdapter`, `PluginComicSourceEntry`.
2. **`src/shared/comics/builtinSources.ts`**:
   - Export `BUILTIN_COMIC_SOURCES: ComicSourceAdapter[]`:
     - **`builtin:comic-feed`**: Matches `.json` URLs or JSON payload with `moonbeamComicFeed === 1` (`typeof` & `chapters` array validated; chapter `pages` optional when `pagesUrl` is supplied for lazy chapter fetch). Supports optional Basic/Bearer/header auth via `ctx.getAuth()`.
     - **`builtin:opds-pse`**: Supports OPDS 1.2 Atom XML (`<feed>`/`<entry>`) with `rel="http://vaemendis.net/opds-pse/stream"` (or `type` starting `application/x-cbz`/`image/`) and `pse:count` page template (`{pageNumber}` -> `1..count`, matching Komga/Kavita/Lanraragi). Also extracts `<title>`, `<author><name>`, cover link (`http://opds-spec.org/image` / `thumbnail`), and optional Basic/Bearer auth (`apiKey` or `username`/`password` via `authFields`).
   - Implement challenge detection helper `detectChallengeResponse(status, headers, bodyText)` recognizing Cloudflare Turnstile/JS challenge (`cf-mitigated`, `Attention Required! | Cloudflare`, `challenges.cloudflare.com`), hCaptcha/reCAPTCHA forms, returning `ERR_CHALLENGE_REQUIRED`.
3. **`src/shared/comics/pluginSource.ts`**:
   - Compile sandboxed JS adapter (`new Function` with shadowed host globals matching `src/shared/sites/pluginSite.ts`: `process`, `require`, `global`, `globalThis`, `window`, `document`, `fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `eval`, `Function` shadowed to `undefined`) expecting object export `{ match?, fetchSeries, fetchChapterPages }`.
   - Inject controlled `ctx` exposing `fetchText`, `fetchJson`, `renderPage` (if `renderPage` provided), `parseHtml`, `parseXml`, `getAuth`, `resolveUrl`, `encodeBase64`, `detectChallenge`.
4. **`src/shared/comics/manifestMerge.ts`**:
   - Pure functions:
     - `buildRemoteComicManifest({ sourceUrl, sourceId, series }) -> ComicManifest` (`sourceKind: 'site'`, sets `pagesLoaded: false` when a chapter has no inline pages yet, creates deterministic `chapter.id`, validates `<= 5000` total pages).
     - `applyChapterPagesToManifest(manifest, chapterId, rawPages) -> { manifest: ComicManifest; chapter: ComicChapter; pageRemap: Record<number, number> }`: populates/replaces pages for `chapterId`, computes image MIME/safe name, shifts subsequent loaded chapters' global 1-based page indices cleanly, and builds exact `oldPageNum -> newPageNum` `pageRemap` map when total page counts before later chapters change!
     - `mergeSyncedComicManifest(existing, series) -> { manifest: ComicManifest; addedChapters: number }`: matches existing chapters stably by `remoteId` -> `sourceUrl` -> normalized `title` preserving `chapter.id`, preserving already-loaded `pages` + `cachedFile` locators for unchanged chapters while appending new remote chapters with `pagesLoaded` accordingly.
     - `computeRemoteComicStats(manifest) -> { totalPages, loadedPages, cachedPages, cachedBytes }`.
5. **`src/shared/comics/sourceRegistry.ts`**:
   - `assertValidComicUrl(rawUrl)`: requires `http:` or `https:`, no embedded credentials (`username`/`password`), normalizes URL.
   - `resolveComicSource({ url, explicitSourceId, pluginSources, ctx })`: prioritizes explicit ID -> enabled `comics:source` plugin sources (`urlPatterns` filter + `adapter.match`) -> built-in adapters.
   - `listComicSourceSummaries(pluginSources)` returning `ComicSourceSummary[]`.
6. **TDD Tests (`tests/comicSources.test.mjs`)**: Test `comic-feed` (eager + lazy), `opds-pse` (Komga Atom XML + `{pageNumber}` template), sandboxed `pluginSource.ts` adapter isolation & `ERR_CHALLENGE_REQUIRED`, lazy `applyChapterPagesToManifest` + `pageRemap`, and `mergeSyncedComicManifest` chapter ID stability.
7. **Verify & Commit**: `node --test tests/comicSources.test.mjs` & `npm test` pass (`src/shared/comics/` clean under strict `tsc`). Commit `feat(comic): implement shared comic source engine, builtin feeds, and lazy manifest merge`.

---

## Task 3: Desktop Transport, Encrypted Auth, Asset Cache Manager, `moonbeam-asset://` & IPC/Preload

**Model:** `inherit` (impl + review)
**Files:**
- Modify: `src/main/sites/siteConnection.ts`
- Modify: `src/main/pluginManager.ts`
- Create: `src/main/comicAuthStore.ts`
- Create: `src/main/comicRemoteService.ts`
- Modify: `src/main/db.ts`
- Modify: `src/main/index.ts`
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Modify: `tests/comicSources.test.mjs`

**Requirements:**
1. **`src/main/sites/siteConnection.ts`**: Extend `createSiteConnection` / export helper `fetchSafeHttpResponse` (or reuse in `comicRemoteService.ts`) accepting whitelisted headers (`Referer`, `User-Agent`, `Accept`, `Authorization`, `Cookie`), manual redirect following (`<= 5` hops) re-running `checkSiteHostSafety`, and **explicitly stripping `Authorization` and `Cookie` whenever `nextUrl.origin !== currentUrl.origin`**. Support `explicitLanOrigin` when the user's imported root URL is an explicit LAN IP/host.
2. **`src/main/pluginManager.ts`**:
   - Validate `manifest.comicSources` (mirroring `validateProfileAssets`: relative safe `.json` path, `<= 512KB`, requires `'comics:source'` permission, validates via `validateComicSourceProfile` + checks referenced `adapter` `.js` file exists inside plugin dir and `<= 512KB`).
   - Add `listEnabledComicSources()` mirroring `listEnabledSiteProfiles()` (honors `pluginSafeMode`).
3. **`src/main/comicAuthStore.ts`**:
   - Manage `<userData>/plugins/comic-source-auth.json` storing `{ [sourceId]: Record<string, string> }`.
   - Values for secret fields encrypted with Electron `safeStorage` (`safe:` prefix when `safeStorage.isEncryptionAvailable()`, fallback `b64:` in headless CI matching `src/main/settings.ts`).
   - Expose `getAuthMeta(sourceId): ComicSourceAuthMeta` (only configured key names, never values), `saveAuth(sourceId, values)` (updates/deletes keys cleanly), and main-only `getAuth(sourceId)`.
4. **`src/main/db.ts`**:
   - Add `remapComicNotePages(docId: string, pageRemap: Record<number, number>): number` inside a SQLite transaction: parses each note's `anchor_json`; if `anchor?.kind === 'comic'` and `pageRemap[anchor.pageNumber]` exists and differs, updates `pageNumber` cleanly and persists `anchor_json`.
5. **`src/main/comicRemoteService.ts`**:
   - Implements `ComicRemoteService`:
     - Uses `linkedom` (`parseHTML`/`DOMParser`) for `SitePlatform` + `siteConnection` SSRF HTTP client + lazy `createElectronSiteBrowser` (`siteBrowser.ts`) for `browser.mode` (`render`/`auto`) + `ComicAuthStore` + `PluginManager.listEnabledComicSources()`.
     - **Import & DB persistence**: `importComicUrl(url, sourceId?)` builds `ComicManifest`, downloads optional cover into PNG (`convertImageCoverToPng` fallback), computes deterministic `fileHash` (`comic-site-v1:<sourceId>:<url>`), deduplicates by `fileHash` or creates `documents` (`format: 'comic'`, `filePath: files/<docId>-assets/comic.json`) + writes `comic.json` + updates `ComicManifestCache`. Atomic rollback on error!
     - **Sync**: `syncComicSource(docId)` re-fetches series metadata/chapters, calls `mergeSyncedComicManifest`, saves `comic.json`, invalidates manifest cache, and updates `documents.title`/`updated_at`.
     - **Lazy Chapter Expand**: `ensureComicChapterPages(docId, chapterId)` locks per `docId:chapterId` (`inflight` dedupe), fetches `fetchChapterPages`, runs `applyChapterPagesToManifest`, persists `comic.json`, calls `db.remapComicNotePages(docId, pageRemap)` when non-empty, updates cover if doc has none yet, updates `readingPercent`/`lastPdfPage` if needed, invalidates cache.
     - **Read-Through & Batch Cache**: `serveRemotePage(docId, pageNumber)` checks `files/<docId>-assets/remote/<sha256(url)>.<ext>`; on miss, deduplicates concurrent fetches per `docId:pageNum`, validates image magic against the 7 comic MIME types and `<= 30MB` byte cap, writes via temp file + atomic rename, persists `cachedFile`/`mime`/`byteSize` to `comic.json` + cache. `downloadChapters(docId, chapterIds?)` runs with concurrency `3`, `AbortController`, throttled progress emitter, and `cancelDownload(docId)`. `clearCache(docId)` removes `files/<docId>-assets/remote/` and strips `cachedFile` fields from `comic.json` while keeping `chapters`, `pages`, cover, and all notes intact. `getCacheStats(docId)` returns `ComicCacheStats`.
6. **`src/main/index.ts`, `src/main/ipc.ts`, `src/preload/index.ts`**:
   - Route `locator.kind === 'remote'` in `moonbeam-asset://files/comic/<docId>/<pageNum>` via `comicRemoteService.serveRemotePage` returning `200` with `'Access-Control-Allow-Origin': '*'` and `'Cache-Control': 'public, max-age=31536000, immutable'`.
   - Cancel any active remote download in `doc:delete` before deleting doc assets.
   - Register all Stage 2 IPC channels and expose all 11 methods + event subscription in `src/preload/index.ts`.
7. **TDD End-to-End Tests (`tests/comicSources.test.mjs`)**: Spin up a local `http.createServer` testing: `comic-feed` import, `opds-pse` Komga XML import, cross-origin redirect stripping `Authorization`/`Cookie`, lazy chapter expansion + `remapComicNotePages`, read-through cache hit & 30MB/non-image rejection, sync adding new chapters without mutating old `chapter.id`, batch download + cancel, and `clearCache` preserving notes.
8. **Verify & Commit**: `npx tsc --noEmit -p tsconfig.node.json` (exit 0) and `npm test` (exit 0). Commit scoped files as `yelle233`.

---

## Task 4: Desktop UI — URL Import, Lazy Chapter Reader, Sync & Offline Cache Manager

**Model:** `inherit` (impl + review)
**Files:**
- Create: `src/renderer/src/components/ComicOnlineModals.tsx`
- Modify: `src/renderer/src/styles/comic.css`
- Modify: `src/renderer/src/components/BookshelfControls.tsx`
- Modify: `src/renderer/src/components/Bookshelf.tsx`
- Modify: `src/renderer/src/components/TopBar.tsx`
- Modify: `src/renderer/src/components/ReaderOutline.tsx`
- Modify: `src/renderer/src/components/ComicReader.tsx`
- Modify: `src/renderer/src/App.tsx`

**Requirements:**
1. **`ComicOnlineModals.tsx`**:
   - `ComicUrlImportModal`: Input URL + optional source dropdown (`自动识别` + `listComicSources()` items), shows matching source hint & collapsible "图源凭据设置" (`authFields`, saving via `saveComicSourceAuth` without showing secrets), handles `ERR_CHALLENGE_REQUIRED` / `ERR_AUTH_REQUIRED` clearly, opens imported comic on success.
   - `ComicCacheSyncModal`: Displays `sourceMeta.sourceUrl`, `lastSyncedAt`, `"同步目录"` button (`syncComicSource`, showing added chapter count + refreshing active reader manifest), per-chapter list showing `title`, `"未展开"` or `"已缓存 X/Y 页"`, multi-select checkboxes, `"缓存选中章节"` / `"缓存全本"`, live progress bar + `"取消"` button (`onComicCacheProgress` + `cancelComicDownload`), and `"清理离线缓存（保留目录与笔记）"` confirmation action.
2. **Bookshelf & Actions (`BookshelfControls.tsx`, `Bookshelf.tsx`, `App.tsx`)**:
   - Add `"导入漫画网址…"` in `#bookshelf-add-panel` alongside `"导入漫画目录…"`.
   - Show subtle online/source indicator & context menu actions (`"同步更新"`, `"离线缓存管理"`) for comic docs whose manifest or path indicates `sourceKind === 'site'` (or `filePath.endsWith('comic.json')` -> open modal).
3. **Reader Lazy Chapter Support & Controls (`ComicReader.tsx`, `TopBar.tsx`, `ReaderOutline.tsx`, `App.tsx`)**:
   - Track `comicManifest` in `App.tsx` / `ComicReader.tsx`: when the user clicks an unloaded chapter in `ReaderOutline` (`pagesLoaded === false` -> `pageJumpRequest` carrying `chapterId` or `page`) OR flips/scrolls onto the final boundary of an active chapter followed by an unloaded next chapter, invoke `window.api.ensureComicChapterPages(docId, chapterId)`, display loading spinner, update manifest & jump cleanly to the chapter's first page.
   - Populate `chapterId` on newly created `kind: 'comic'` note anchors inside `ComicReader.tsx`.
   - Add `"同步"` and `"缓存"` buttons on `TopBar` when reading a `'comic'` with `manifest?.sourceKind === 'site'`.
4. **Verify & Commit**: `npx tsc --noEmit -p tsconfig.node.json`, `npx tsc --noEmit -p tsconfig.web.json`, `npm test`, and `npm run build` MUST all exit `0`. Commit scoped files as `yelle233`.

---

## Task 5: Android Native Extensions (`PluginStore.kt`, `SiteHttpClient.kt`, `ComicAuthStore.kt`, `ComicArchive.kt`, `LibraryDatabase.kt`, `MainActivity.kt`)

**Model:** `inherit` (impl + review)
**Files:**
- Modify: `android/app/src/main/java/com/moonbeam/reader/PluginStore.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/SiteHttpClient.kt`
- Create: `android/app/src/main/java/com/moonbeam/reader/ComicAuthStore.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/LibraryDatabase.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/MainActivity.kt`

**Requirements:**
1. **`PluginStore.kt`**: Add `"comics:source"` to `ALLOWED_PERMISSIONS`; validate `manifest.comicSources` (mirroring `siteProfiles`: max 16 safe `.json`, schema & `adapter` `.js` asset `<= 512KB`, requires `"comics:source"` permission); expose `listEnabledComicSources()`.
2. **`SiteHttpClient.kt`**: Support optional `headers` JSONObject (`Referer`, `User-Agent`, `Accept`, `Authorization`, `Cookie` whitelist only) AND on redirect (`currentOrigin != prevOrigin`), strip `Authorization` & `Cookie` headers before the next hop! Expose `fetchBytesWithHeaders` (capped at `MAX_COMIC_PAGE_BYTES = 30MB` for comic pages).
3. **`ComicAuthStore.kt`**: AES/GCM AndroidKeyStore per-source secret storage (`comic-source-auth.json`, matching `SettingsStore.kt` crypto helpers), exposing `getAuthMeta(sourceId)`, `saveAuth(sourceId, values)`, and native-only `getAuth(sourceId)`.
4. **`LibraryDatabase.kt`**: Add `remapComicNotePages(docId: String, remap: Map<Int, Int>): Int` inside a database transaction (`beginTransaction()` / `setTransactionSuccessful()`).
5. **`ComicArchive.kt` & `MainActivity.kt`**:
   - Handle `locator.kind == "remote"` in `serveComicPage`: check `files/<docId>-assets/remote/<sha256>.<ext>`; if missing, read-through download via `SiteHttpClient` (with per-doc/page lock deduplicating concurrent page loads, `authStore.getAuth(sourceId)` injected **only** on matching `sourceUrl` origin, real image magic check, `<= 30MB` cap, atomic rename), update `comic.json` (`cachedFile`), return `WebResourceResponse` with `Access-Control-Allow-Origin: *`.
   - Expose native RPC channels in `MainActivity.kt`:
     - `comic:list-plugin-sources`
     - `comic:get-auth-meta` / `comic:save-auth`
     - `comic:fetch-http` (injects `auth` only when target origin matches allowed/source origin; returns base64/text + finalUrl + headers metadata without exposing plaintext auth to JS if configured via authStore — or pass auth fields cleanly only inside native `getAuth` injection / sandbox) *(Note: keep `comic:fetch-http` returning fetched response only, injecting secret headers inside native for the declared `sourceId` when origin matches, so plaintext API Key/Cookie from `ComicAuthStore` never crosses JS/DOM boundary unnecessarily! Also provide non-secret `ctx.getAuth()` metadata or explicit auth injection mode for plugins! Let's support injecting `auth` natively for `{ sourceId, injectAuthOrigin }` AND allowing `ctx.getAuth()` only inside `pluginSource` for plugins that build custom headers like Basic Auth / custom query params! Document the exact contract cleanly in Task 5 & 6.)*
     - `comic:render-page` (reusing `siteRenderHost` with SSRF guards)
     - `comic:save-remote-comic` (creates doc + writes `comic.json` + optional PNG cover + dedupe/rollback)
     - `comic:update-remote-manifest` (`comic.json` atomic save + cache invalidation)
     - `comic:cache-remote-page` (single-page prefetch download -> `{ cachedFile, mime, byteSize }`)
     - `comic:clear-cache` / `comic:cache-stats` / `comic:remap-note-pages`
6. **Verify & Commit**: Offline `gradle -p android :app:compileDebugKotlin --offline` & `:app:assembleDebug --offline` exit `0`. Commit scoped files as `yelle233`.

---

## Task 6: Android Mobile JS Service (`src/mobile/comics/`) & Mobile UI Parity

**Model:** `inherit` (impl + review)
**Files:**
- Create: `src/mobile/comics/androidComicService.ts`
- Modify: `src/mobile/nativeBridge.ts`
- Create: `src/mobile/components/MobileComicOnlineSheets.tsx`
- Modify: `src/mobile/components/MobileBookshelf.tsx`
- Modify: `src/mobile/MobileApp.tsx`
- Modify: `src/mobile/components/MobileComicReader.tsx`
- Modify: `src/mobile/components/MobileReader.tsx`
- Modify: `src/mobile/styles/mobile.css`

**Requirements:**
1. **`src/mobile/comics/androidComicService.ts` & `src/mobile/nativeBridge.ts`**:
   - Wire all 11 Stage 2 `BanduApi` methods (`listComicSources`, `getComicSourceAuthMeta`, `saveComicSourceAuth`, `importComicUrl`, `syncComicSource`, `ensureComicChapterPages`, `downloadComicChapters`, `cancelComicDownload`, `clearComicCache`, `getComicCacheStats`, `onComicCacheProgress`) with `!nativeAvailable` guards.
   - Orchestrate `src/shared/comics/` (`BUILTIN_COMIC_SOURCES`, `runComicPluginAdapter`, `resolveComicSource`, `buildRemoteComicManifest`, `mergeSyncedComicManifest`, `applyChapterPagesToManifest`, `computeRemoteComicStats`) over `webSitePlatform` (`DOMParser`) + native RPCs (`comic:fetch-http`, `comic:render-page`, etc.).
   - Batch download concurrency `3`, `AbortController`, temp cancel tracking, throttled `ComicCacheProgressEvent` notifications.
2. **`MobileComicOnlineSheets.tsx`, `MobileBookshelf.tsx`, `MobileApp.tsx`, `MobileComicReader.tsx`, `MobileReader.tsx`, `mobile.css`**:
   - Add `"导入漫画网址…"` in `MobileBookshelf`'s `"导入内容"` sheet opening `MobileComicUrlImportSheet` (URL input, source picker, inline credential config, challenge/auth error alerts, calling `refreshLibrary()` before `openDoc` in `MobileApp`).
   - Support lazy chapter loading (`ensureComicChapterPages`) on outline tap and next-chapter boundary inside `MobileComicReader` / `MobileReader`, `chapterId` on mobile comic notes, and `"同步新章节"` + `"离线缓存管理"` bottom sheet accessible from reader appearance/action sheet and bookshelf card menu.
3. **Verify & Commit**: ALL 5 gates (`npm run typecheck`, `npm test`, `npm run build`, `npm run build:mobile`, offline `:app:assembleDebug`) MUST exit `0`. Commit scoped files as `yelle233`.

---

## Task 7: Parity Tests, Community Plugin Authoring Guide & Whole-Branch Final Verification

**Model:** `flash` (impl + review) -> followed by whole-branch `pro` review (`c3072c8..HEAD`)
**Files:**
- Modify: `tests/comicSources.test.mjs`
- Create: `docs/comic-source-plugin-guide.md`

**Requirements:**
1. Expand `tests/comicSources.test.mjs` with cross-platform Kotlin <-> TS parity tests inspecting `PluginStore.kt`, `SiteHttpClient.kt` (cross-origin redirect `Authorization`/`Cookie` stripping), `ComicAuthStore.kt`, `ComicArchive.kt` (remote caching + `Access-Control-Allow-Origin: *`), `MainActivity.kt` RPC names, `androidComicService.ts`, and `src/mobile/nativeBridge.ts` coverage of all Stage 2 `BanduApi` methods.
2. Write `docs/comic-source-plugin-guide.md` documenting `manifest.json` (`"comics:source"` + `comicSources`), source JSON schema (`urlPatterns`, `browser`, `authFields`, `headers`), sandbox `adapter.js` API (`match`, `fetchSeries`, `fetchChapterPages`, `ctx.*`), and a complete runnable example plugin.
3. Run all 5 verification gates (`npm run typecheck && npm test && npm run build && npm run build:mobile` + offline `gradle -p android :app:assembleDebug --offline`) and confirm exit `0`.
4. Commit scoped files as `yelle233`, run whole-branch `pro` review (`c3072c8..HEAD`) against `docs/superpowers/specs/2026-12-17-comic-online-sources-design.md`, resolve any Critical/Important findings with one fix pass + gate re-run, and present Chinese completion summary (remaining on `feat/comic`).
