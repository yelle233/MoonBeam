# Android DocSite Parity Implementation Plan

> **For agentic workers:** Execute task-by-task with verification and diff review after every task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver 100% Desktop-parity DocSite import, incremental resync, lazy/batch offline image caching, unified bookshelf cards & grouping, hierarchical TOC & full-site search, cross-page AI tutor, and plugin `sites:profile` (with L2/L3 JS rendering fallback) on Android.

**Architecture:** Extract Desktop's platform-agnostic DocSite parsing/navigation/snapshot engine into `src/shared/sites/` parameterized by `SitePlatform` + `SiteStore` + `SiteSource` + `SiteRenderFn` (Desktop injects `linkedom` + Node fs/SQLite; Android injects native WebView `DOMParser` + thin Kotlin native modules for SSRF-safe HTTP, SQLite v6 + FTS4, on-demand/batch image caching, offscreen WebView rendering, plugin profile loading, and cross-page AI tutor).

**Tech Stack:** TypeScript 5 (ES2022), React 18, Vite (`vite.mobile.config.ts`), Electron-Vite, Kotlin 1.9 / JVM 17, Android SDK 26–35 (`androidx.webkit`, `android.database.sqlite` FTS4, `HttpURLConnection`), Node test runner (`tests/smoke.mjs`, `tests/docsite.test.mjs`).

## Global Constraints

- Zero new Gradle dependencies in `android/app/build.gradle.kts` (keep APK lean, `minSdk = 26`, `targetSdk = 35`).
- Zero `node:*` imports or `Buffer` usage inside `src/shared/sites/**` so `tsconfig.node.json`, `tsconfig.web.json`, and `tsconfig.mobile.json` all compile cleanly (add `/// <reference lib="dom" />` and `/// <reference lib="dom.iterable" />` on DOM-using shared files because `tsconfig.node.json` omits `DOM` from `lib`).
- Desktop behavior and all 7 existing `tests/docsite.test.mjs` tests plus 112 `tests/smoke.mjs` tests must remain 100% green at every milestone.
- SQLite FTS4 (`doc_chunks_fts` with explicit `docid` and `cjk_bigrams`) on Android for universal API 26–35 compatibility, with `LIKE` fallback.
- SSRF protection on every HTTP request, redirect hop, and offscreen WebView request (block loopback/private/link-local/CGNAT/metadata IPs unless explicitly matching user-supplied `explicitLanOrigin`).
- Do NOT include Devin or bot attribution trailers in any git commit message.

---

## File Structure

### Shared Engine (`src/shared/sites/`)
- `platform.ts` — `SitePlatform`, `SiteStore`, `SiteStageHandle`, `SiteResource`, `SiteSource`, `SiteRenderRequest`, `SiteRenderResult`, `SiteRenderFn`, pure-JS sync `sha256Hex`, UTF-8/base64 helpers.
- `importConcurrency.ts` — `downloadSlots`, `orderLookahead`, `limitActive`, `inOrder`, `waitWithSignal`.
- `siteImage.ts` — `detectImageMime(bytes: Uint8Array)`, `imageExtension(mime, bytes: Uint8Array)`.
- `siteUrl.ts` — `encodePath`, `inScope`, `resolveSiteRef`, `scopedPageId`.
- `sidebarMerge.ts` — `SidebarItem`, `SidebarMerge`.
- `siteNavigation.ts` — `NavEntry`, `NavPosition`, `indexNavigation`, `pageNavigation`.
- `sphinx.json` & `sphinxNavigation.ts` — Sphinx profile & `SphinxNavigation`, `extractSphinxPageNav`.
- `siteSitemap.ts` — `readSitemapUrls(source, platform, checkCancel, ...)`.
- `pluginSite.ts` — `selectProfileBody`, `SiteAdapterResult`, `matchPluginProfile`, `readPluginSite`.
- `snapshot.ts` — `PageInputs`, `SiteDocState`, `PageChange`.
- `docSiteEngine.ts` — `importDocSiteCore`, `resyncDocSiteCore`.

### Desktop Thin Wrappers (`src/main/sites/`)
- Keep existing public exports in `docSite.ts`, `pluginSite.ts`, `siteSitemap.ts`, `siteImage.ts`, `snapshot.ts`, `siteNavigation.ts`, `sphinxNavigation.ts`, `sidebarMerge.ts`, `importConcurrency.ts`, `siteSource.ts` delegating to `src/shared/sites/` with `nodeSitePlatform` + `createNodeSiteStore`.

### Android Native Host (`android/app/src/main/java/com/moonbeam/reader/`)
- Modify `LibraryDatabase.kt` — Schema v6, FTS4 `doc_chunks_fts`, DocSite CRUD/staging/delta/search/TOC/delete, `chat_sessions.site_id`, `shelf_group_items` `'site'` owner.
- Modify `PluginStore.kt` — Add `"sites:profile"`, validate `manifest.siteProfiles`, add `listEnabledSiteProfiles()`.
- Create `SiteHttpClient.kt` — SSRF-safe `HttpURLConnection` fetcher with DNS check, manual redirects, conditional headers, gzip, size caps, cancellation.
- Create `SiteAssetCache.kt` — In-flight deduplicated on-demand asset fetch + background batch cache with progress & cancellation.
- Create `SiteRenderHost.kt` — Isolated offscreen Android `WebView` sandbox for L2/L3 JS rendering with origin lock, SSRF check, ready/settle/expand probe, timeout & recycling.
- Modify `LlmClient.kt` — Site-scoped cross-page tutor context & `[原文 N]` evidence assembly.
- Modify `MainActivity.kt` — Wire `serveUserAsset` on-demand image proxy, `chooseCoverLauncher` `"site"` target kind, `recoverSiteStages` on startup, and all `site:*` / `site-store:*` / `site-http:*` / `site-render:*` / `plugin:list-site-profiles` channels.

### Mobile Bridge & UI (`src/mobile/`)
- Create `src/mobile/sites/androidSitePlatform.ts` — Native WebView `DOMParser` + sync `sha256Hex` + `crypto.randomUUID()`.
- Create `src/mobile/sites/androidSiteSource.ts` — `SiteSource` + `SiteRenderFn` backed by Kotlin `site-http:*` & `site-render:*`.
- Create `src/mobile/sites/androidSiteStore.ts` — `SiteStore` backed by Kotlin `site-store:*`.
- Create `src/mobile/sites/androidSiteEngine.ts` — In-app import/resync coordinator (cancellation, `AbortController`, progress fanout).
- Modify `src/mobile/nativeBridge.ts` — Complete `site:*` and `owner: 'site'` `window.api` contract.
- Modify `src/mobile/MobileApp.tsx`, `src/mobile/components/MobileBookshelf.tsx`, `src/mobile/components/MobilePluginsSheet.tsx`, `src/mobile/components/MobileReader.tsx`, `src/mobile/components/MobileFlowReader.tsx`, `src/mobile/styles/mobile.css`.

---

### Task 1: Extract Platform-Agnostic Shared DocSite Engine (`src/shared/sites/`) & Web-Adapter Tests

**Files:**
- Create: `src/shared/sites/platform.ts`, `src/shared/sites/importConcurrency.ts`, `src/shared/sites/siteImage.ts`, `src/shared/sites/siteUrl.ts`, `src/shared/sites/sidebarMerge.ts`, `src/shared/sites/siteNavigation.ts`, `src/shared/sites/sphinx.json`, `src/shared/sites/sphinxNavigation.ts`, `src/shared/sites/siteSitemap.ts`, `src/shared/sites/pluginSite.ts`, `src/shared/sites/snapshot.ts`, `src/shared/sites/docSiteEngine.ts`
- Modify: `src/main/sites/docSite.ts`, `src/main/sites/pluginSite.ts`, `src/main/sites/siteSitemap.ts`, `src/main/sites/siteImage.ts`, `src/main/sites/snapshot.ts`, `src/main/sites/siteNavigation.ts`, `src/main/sites/sphinxNavigation.ts`, `src/main/sites/sidebarMerge.ts`, `src/main/sites/importConcurrency.ts`, `src/main/sites/siteSource.ts`
- Test: `tests/docsite.test.mjs`

**Interfaces:**
- Produces in `src/shared/sites/platform.ts`:
  - `SitePlatform`: `{ parseHtml(html: string): Document; parseXml(xml: string): Document; sha256Hex(data: string | Uint8Array): string; randomUuid(): string; decodeUtf8(bytes: Uint8Array): string; encodeUtf8(text: string): Uint8Array; decodeBase64(b64: string): Uint8Array }`
  - `SiteResource`: `{ stamp: string; bytes?: Uint8Array; basePath?: string; imageExt?: string; imageMime?: string }`
  - `SiteSource`: `{ root: string; readEntry(): Promise<SiteResource>; readPage(path: string, stamp?: string): Promise<SiteResource>; readSitemap(url?: string): Promise<SiteResource>; readAsset(rel: string, stamp?: string): Promise<SiteResource>; readExternalAsset?(url: string, stamp?: string): Promise<SiteResource>; readOriginAsset?(pathname: string, stamp?: string): Promise<SiteResource> }`
  - `SiteStageHandle`: `{ writeAsset(stored: string, bytes: Uint8Array): Promise<void>; writePage(id: string, hash: string, html: string, chunks: DocChunkInput[]): Promise<string>; addPage(stagedName: string, destFilePath: string): void; addAsset(stored: string, destFilePath: string): void; commit(publish: () => Promise<void>, retireFiles: string[]): Promise<void>; abort(): Promise<void> }`
  - `SiteStore`: async-compatible interface covering `beginSite`, `listDocSites`, `listSitePages`, `siteSnapshot`, `siteNavEntries`, `isSiteLazyAssets`, `hasAssetFile`, `writeDirectAsset`, `publishInitialPage`, `discardPendingSitePage`, `setInitialNavigation`, `registerSiteAssets`, `pruneSiteAssets`, `deleteSite`, `startStage`, `publishSiteDelta`, `siteAssetRefs`.
  - Pure-JS sync `sha256Hex(data: string | Uint8Array): string`.
- Produces in `src/shared/sites/docSiteEngine.ts`:
  - `importDocSiteCore(source, store, platform, options)` -> `Promise<string>`
  - `resyncDocSiteCore(siteId, sourceFactory, store, platform, options)` -> `Promise<void>`

- [ ] **Step 1:** Implement `src/shared/sites/` modules cleanly with zero `node:*` imports and `/// <reference lib="dom" />` where DOM types appear; keep `importDocSiteCore` & `resyncDocSiteCore` functionally identical to Desktop `docSite.ts`.
- [ ] **Step 2:** Update `src/main/sites/` modules to delegate/re-export from `src/shared/sites/` using `nodeSitePlatform` (`linkedom` + `node:crypto`) and `createNodeSiteStore(archiveRoot, db)` wrapping `LibraryDatabase`, `fs`, and `siteStage`.
- [ ] **Step 3:** Add Web-adapter tests in `tests/docsite.test.mjs` verifying pure-JS `sha256Hex` (matching `node:crypto` on ASCII/UTF-8/binary), Sphinx import + incremental resync + cancel cleanup, and plugin `sites:profile` (L1 + L2/L3 `renderPage`) using a browser-style `SitePlatform` and in-memory `SiteStore`.
- [ ] **Step 4:** Run `npm run typecheck` and `npm test` — confirm 0 TS errors across node/web/mobile tsconfigs and all tests pass.
- [ ] **Step 5:** Review full diff and commit (`refactor(docsite): extract platform-agnostic DocSite engine to src/shared/sites`).

---

### Task 2: Android SQLite v6 + FTS4 Full-Site Search & `PluginStore` `sites:profile`

**Files:**
- Modify: `android/app/src/main/java/com/moonbeam/reader/LibraryDatabase.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/PluginStore.kt`
- Test: `tests/smoke.mjs`

**Interfaces:**
- Produces in `LibraryDatabase.kt` (version `6`):
  - Tables: `doc_sites`, `site_nav_nodes`, `site_covers`, `site_assets`, `doc_chunks_fts` (FTS4 with explicit `docid` and `cjk_bigrams`), `documents` site columns (`site_id`, `site_path`, `nav_order`, `site_inputs`, `source_removed`), `chat_sessions.site_id` (nullable mutual exclusion with `doc_id`).
  - Methods: `listDocSites(siteId: String? = null)`, `getDocSite(siteId: String)`, `listSitePages(siteId: String)`, `siteNavChildren(siteId: String, parent: Int?)`, `siteNavTrail(siteId: String, docId: String, fragment: String)`, `getSiteBreadcrumb(siteId: String, docId: String)`, `siteNavEntries(siteId: String)`, `siteNeighbors(docId: String)`, `siteSnapshot(siteId: String)`, `beginSite(...)`, `publishInitialPage(...)`, `discardPendingSitePage(siteId, docId)`, `setInitialNavigation(...)`, `publishSiteDelta(...)`, `isSiteLazyAssets(siteId)`, `registerSiteAssets(siteId, assets)`, `getSiteAsset(siteId, stored)`, `listPendingSiteAssets(siteId)`, `markSiteAssetCached(siteId, stored, mime, stamp)`, `markSiteAssetUnavailable(siteId, stored)`, `pruneSiteAssets(siteId, liveStored)`, `getSiteDeleteSummary(siteId)`, `deleteSiteRecords(siteId)`, `recoverSiteStages()`, `searchSiteChunks(siteId, query, limit)`, `getSiteTocSummary(siteId, query)`, `readSiteCover(siteId, coverId)`, `setSiteCover(siteId, png)`, `resetSiteCover(siteId)`, plus `owner == "site"` support in `setFavorite`, `rename`, `listShelfGroups`, `setItemShelfGroups`, `listChatSessions`, `createChatSession`, `listChatMessages`, `addChatMessage`.
- Produces in `PluginStore.kt`:
  - `"sites:profile"` in `ALLOWED_PERMISSIONS`, validated `manifest.siteProfiles`, `listEnabledSiteProfiles(): JSONArray`.

- [ ] **Step 1:** Upgrade `LibraryDatabase.kt` to version 6 with complete `onCreate` and `onUpgrade(oldVersion < 6)` DDL, FTS4 `doc_chunks_fts` sync & backfill, and all DocSite DB & staging methods.
- [ ] **Step 2:** Update `PluginStore.kt` to allow `"sites:profile"`, validate `siteProfiles`, and load normalized profile JSONs via `listEnabledSiteProfiles()`.
- [ ] **Step 3:** Add Android DB v6 + FTS4 + `PluginStore` `sites:profile` checks to `tests/smoke.mjs`.
- [ ] **Step 4:** Verify Kotlin compilation via `cd android && ./gradlew :app:compileDebugKotlin --no-daemon` and `npm test`.
- [ ] **Step 5:** Review full diff and commit (`feat(android): add SQLite v6 DocSite schema, FTS4 search, and plugin sites:profile`).

---

### Task 3: Android Native HTTP/SSRF, Image Cache, Offscreen Renderer, Cross-Page AI & `MainActivity` Channels

**Files:**
- Create: `android/app/src/main/java/com/moonbeam/reader/SiteHttpClient.kt`
- Create: `android/app/src/main/java/com/moonbeam/reader/SiteAssetCache.kt`
- Create: `android/app/src/main/java/com/moonbeam/reader/SiteRenderHost.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/LlmClient.kt`
- Modify: `android/app/src/main/java/com/moonbeam/reader/MainActivity.kt`
- Test: `tests/smoke.mjs`

**Interfaces:**
- Produces in `SiteHttpClient.kt`:
  - `isHostSafe(url: URL, explicitLanOrigin: String?): Boolean`
  - `fetch(reqId: String, taskId: String?, urlStr: String, stamp: String?, maxBytes: Int, explicitLanOrigin: String?): FetchResult` (returns `{ status, notModified, stamp, contentType, bytes, finalUrl }`)
  - `cancelTask(taskId: String)`
- Produces in `SiteAssetCache.kt`:
  - `fetchAssetOnDemand(siteId: String, stored: String): CachedAsset?`
  - `cacheSiteAssets(siteId: String, onProgress: (JSONObject) -> Unit): JSONObject`
  - `cancelSiteCache(siteId: String)`
- Produces in `SiteRenderHost.kt`:
  - `render(taskId: String, req: JSONObject): JSONObject` (`{ html, finalUrl }`)
  - `cancelTask(taskId: String)` / `dispose()`
- Produces in `MainActivity.kt` NativeBridge channels:
  - Query/actions: `site:list`, `site:pages`, `site:nav-trail`, `site:nav-children`, `site:neighbors`, `site:search`, `site:toc-summary`, `site:delete-summary`, `site:delete`, `site:cache-assets`, `site:cancel-cache`, `plugin:list-site-profiles`
  - Engine host RPCs: `site-http:fetch`, `site-http:cancel`, `site-render:page`, `site-render:cancel`, `site-store:begin`, `site-store:snapshot`, `site-store:nav-entries`, `site-store:is-lazy`, `site-store:has-asset`, `site-store:write-asset`, `site-store:publish-initial`, `site-store:discard-pending`, `site-store:set-initial-nav`, `site-store:register-assets`, `site-store:prune-assets`, `site-store:stage-start`, `site-store:stage-write-asset`, `site-store:stage-write-page`, `site-store:stage-commit`, `site-store:stage-abort`, `site-store:asset-refs`
  - Owner-aware extensions: `doc:favorite`, `doc:rename`, `doc:read-cover`, `doc:choose-cover`, `doc:reset-cover`, `shelf-group:set-item-groups`, `chat:list-sessions`, `chat:create-session`

- [ ] **Step 1:** Implement `SiteHttpClient.kt`, `SiteAssetCache.kt`, and `SiteRenderHost.kt` with strict SSRF checks, magic-byte MIME validation, concurrency limits, and clean cancellation/disposal.
- [ ] **Step 2:** Extend `LlmClient.kt` `streamTutor` to handle site-scoped sessions (`session.siteId != null`) with full cross-page context assembly matching Desktop `siteTutor.ts` (`breadcrumb`, `neighbors`, `tocOverview`, `matchedPages`, current page chunks + `searchSiteChunks` + adjacent chunks, numbered `[原文 N]` `DocumentEvidence` with `docId`/`docTitle`/`headingPath`/`chunkIndex`/`siteRevision`).
- [ ] **Step 3:** Wire all native channels, `serveUserAsset` on-demand image proxy, `chooseCoverLauncher` `"site"` handling, `recoverSiteStages()` on startup, and `SiteRenderHost.dispose()` in `onDestroy()` inside `MainActivity.kt`.
- [ ] **Step 4:** Add native HTTP/SSRF, image cache, render host, and cross-page tutor assertions to `tests/smoke.mjs`, then run `cd android && ./gradlew :app:compileDebugKotlin --no-daemon` and `npm test`.
- [ ] **Step 5:** Review full diff and commit (`feat(android): implement SSRF-safe SiteHttpClient, SiteAssetCache, SiteRenderHost, and cross-page AI tutor`).

---

### Task 4: Mobile DocSite Bridge (`src/mobile/sites/` & `nativeBridge.ts`) & Bookshelf Parity

**Files:**
- Create: `src/mobile/sites/androidSitePlatform.ts`, `src/mobile/sites/androidSiteSource.ts`, `src/mobile/sites/androidSiteStore.ts`, `src/mobile/sites/androidSiteEngine.ts`
- Modify: `src/mobile/nativeBridge.ts`, `src/mobile/MobileApp.tsx`, `src/mobile/components/MobileBookshelf.tsx`, `src/mobile/components/MobilePluginsSheet.tsx`, `src/mobile/styles/mobile.css`
- Test: `tests/smoke.mjs`

**Interfaces:**
- Produces in `src/mobile/sites/androidSiteEngine.ts`:
  - `importAndroidSiteUrl(url, requestId, onActivity, onProgress)` / `cancelAndroidSiteImport(requestId)`
  - `resyncAndroidSite(siteId, onProgress)` / `cancelAndroidSiteSync(siteId)`
  - `deleteAndroidSite(siteId)` (aborts active sync/cache before deleting)
- Produces in `src/mobile/nativeBridge.ts`:
  - Complete `window.api` DocSite methods matching `src/preload/index.ts` and `src/shared/types.ts`.

- [ ] **Step 1:** Implement `src/mobile/sites/*` adapters connecting `src/shared/sites/docSiteEngine.ts` to Kotlin `site-http:*`, `site-render:*`, `site-store:*`, and `plugin:list-site-profiles`.
- [ ] **Step 2:** Complete `src/mobile/nativeBridge.ts` with all `site:*` channels, `site:progress` event forwarding, and `owner: 'site'` parameters on shared document/group/chat methods.
- [ ] **Step 3:** Wire `useDocSite` into `MobileApp.tsx` and upgrade `MobileBookshelf.tsx` (`+` import picker sheet + visual Paste-Link sheet, unified single-grid site cards with covers/badges/drag-to-group, `html` format filter, site action sheet with sync/cache/group/favorite/rename/cover/delete-summary confirmation) + `MobilePluginsSheet.tsx` (`sites:profile` badge) + `mobile.css`.
- [ ] **Step 4:** Run `npm run typecheck`, `npm run build:mobile`, and `npm test`.
- [ ] **Step 5:** Review full diff and commit (`feat(mobile): wire Android DocSite engine bridge and bookshelf parity`).

---

### Task 5: Mobile Reader Parity (Site TOC/Search, Internal Links, Cross-Page AI Evidence) & Full Build Verification

**Files:**
- Modify: `src/mobile/MobileApp.tsx`, `src/mobile/components/MobileReader.tsx`, `src/mobile/components/MobileFlowReader.tsx`, `src/mobile/styles/mobile.css`
- Test: `tests/smoke.mjs`

- [ ] **Step 1:** Update `MobileApp.tsx` to mount `MobileReader` with `key={activeDoc.siteId ? \`site:${activeDoc.siteId}\` : activeDoc.id}`, manage site-scoped chat sessions (`owner: 'site'`), preserve active AI stream across same-site page switches, and wire `openSitePage` / `handleOpenSiteSearchHit` / `handleJumpToEvidence` / `handleEvidenceJumpResult`.
- [ ] **Step 2:** Upgrade `MobileReader.tsx` TOC bottom sheet with 「站点目录 / 本页标题」 segmented view reusing shared `SiteNavigation.tsx`, render `docTitle` tags on cross-page messages, and make `[原文 N]` citations trigger `onJumpToEvidence` with toast feedback if a page/chunk was removed or changed.
- [ ] **Step 3:** Upgrade `MobileFlowReader.tsx` to intercept `a[data-site-doc]` and `a[href^="#"]`, render bottom `m-site-footer` prev/next bar, report visible `activeChunkIndex`, and handle `evidenceJumpTarget` via `locateEvidenceInSections` with scroll + highlight animation.
- [ ] **Step 4:** Add comprehensive mobile DocSite bridge/bookshelf/reader regression tests in `tests/smoke.mjs`, then run full final gates:
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
  - `npm run build:android`
- [ ] **Step 5:** Review full diff and commit (`feat(mobile): add DocSite reader navigation, full-site search, and cross-page AI tutor`).
