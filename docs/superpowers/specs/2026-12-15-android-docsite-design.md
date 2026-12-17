# Android DocSite Parity Design Specification

**Date:** 2026-12-15  
**Branch:** `feat/android-docsite`  
**Status:** Draft for Review

## 1. Goal & Scope

Bring full parity with Desktop's DocSite capabilities to the Android app (`android/` + `src/mobile/`) without adding third-party Gradle dependencies or duplicating HTML/Sphinx/plugin-profile parsing logic across platforms.

### In Scope
- **Import & Sync**: Paste HTTP(S) URL to import native Sphinx sites and plugin-declared `sites:profile` sites (including L1 static, L2 probe, and L3 JS-rendered fallback), incremental atomic resync, cancel import/resync, and lazy + batch offline image caching.
- **Bookshelf Parity**: Unified single-grid display of folders, documents, and DocSites; format filter (`html`), search, favorites, sorting, custom site covers, drag-to-group/remove-from-group with `owner: 'site'`, sync/cache progress states, and safe delete confirmation with page/note/session counts.
- **Reader & Navigation Parity**: Offline HTML rendering in `MobileFlowReader`, internal link interception (`data-site-doc` / `data-site-url`), `#fragment` anchor scrolling, bottom previous/next neighbor bar, lazy hierarchical `SiteNavigation` tree in a mobile bottom sheet, and full-site CJK + non-CJK search jumping directly to target page/chunk.
- **Cross-Page AI Tutor Parity**: Site-scoped chat sessions (`chat_sessions.site_id`), unbroken streaming when switching pages within the same site, cross-page context assembly (breadcrumb, neighbors, top-level TOC, title-matched pages, current-page chunks + full-site search hits & adjacent chunks), and clickable `[原文 N]` cross-page evidence jumps with highlight feedback.
- **Plugin SDK v2 Parity**: Enable the 13th permission (`sites:profile`) and `manifest.siteProfiles` loading in Android `PluginStore.kt` and `MobilePluginsSheet.tsx`.

### Non-Goals
- Background lock-screen Android `ForegroundService` / notification-bar crawling (foreground in-app import with resumable incremental resync is the chosen model).
- Bundling third-party native SQLite or Jsoup libraries into the APK.

---

## 2. Layered Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│ Mobile UI (WebView React)                                          │
│  MobileApp · MobileBookshelf · MobileReader · MobileFlowReader     │
│  Shared: useDocSite · SiteNavigation · shelfFolders · flowParser   │
└───────────────────────────────┬────────────────────────────────────┘
                                │ window.api (100% Desktop-compatible)
┌───────────────────────────────▼────────────────────────────────────┐
│ Shared Core Engine (src/shared/sites/)                             │
│  docSiteEngine · pluginSite · sphinxNavigation · siteNavigation    │
│  sidebarMerge · siteSitemap · siteImage · snapshot · concurrency   │
│  Platform adapters: Desktop (Node + linkedom) | Android (WebView)  │
└───────────────────────────────┬────────────────────────────────────┘
                                │ nativeBridge (JSON-RPC)
┌───────────────────────────────▼────────────────────────────────────┐
│ Android Native Host (Kotlin, zero new Gradle deps)                 │
│  LibraryDatabase (v6 + FTS4) · SiteHttpClient (SSRF-safe)          │
│  SiteAssetCache + shouldInterceptRequest · SiteRenderHost (WebView)│
│  PluginStore (sites:profile) · LlmClient (cross-page site tutor)   │
└────────────────────────────────────────────────────────────────────┘
```

### 2.1 Shared TypeScript Core (`src/shared/sites/`)

Extract all platform-agnostic DocSite logic from `src/main/sites/` into `src/shared/sites/`, and update `src/main/sites/` to import from `src/shared/sites/` with zero behavior change on Desktop:

| Shared Module | Responsibility |
| --- | --- |
| `platform.ts` | Defines `SitePlatform` (`parseHtml`, `parseXml`, `sha256Hex`, `randomUuid`, `utf8Decode`, `utf8Encode`) plus pure-JS sync SHA-256 fallback for WebView and `SiteStore` persistence interface. |
| `importConcurrency.ts` | `downloadSlots`, `orderLookahead`, priority `limitActive`, `inOrder`, `waitWithSignal`. |
| `siteImage.ts` | Magic-byte image signature validation (`detectImageMime`, `imageExtension`) operating on `Uint8Array`. |
| `siteUrl.ts` | `encodePath`, `inScope`, `resolveSiteRef`, `scopedPageId` (using `SitePlatform.sha256Hex`). |
| `sidebarMerge.ts` | `SidebarMerge` multi-page sidebar tree merger. |
| `siteNavigation.ts` | `indexNavigation`, `pageNavigation`, `NavEntry`, `NavPosition`. |
| `sphinx.json` & `sphinxNavigation.ts` | Built-in Sphinx profile and toctree extractor (`SphinxNavigation`, `extractSphinxPageNav`). |
| `siteSitemap.ts` | Bounded same-origin `<urlset>` & `<sitemapindex>` reader using `SitePlatform.parseXml`. |
| `pluginSite.ts` | Declarative `SiteProfile` matching, L1 static / L2 probe / L3 CSR extraction, CSS body selection, sidebar extraction. |
| `snapshot.ts` | `PageInputs`, `SiteDocState`, `PageChange` types. |
| `docSiteEngine.ts` | `importDocSite` & `resyncDocSite` orchestrators accepting `SiteSource`, `SiteStore`, `SitePlatform`, `SiteProfile[]`, and `SiteRenderFn`. |

**Platform Implementations:**
- **Desktop (`src/main/sites/`)**: Supplies `linkedom` (`parseHTML`, `DOMParser`), `node:crypto`, `httpSiteSource`, `createElectronSiteBrowser`, and `NodeSiteStore` wrapping `LibraryDatabase + fs + siteStage`.
- **Android (`src/mobile/sites/`)**: Supplies WebView native `new DOMParser().parseFromString(..., 'text/html' | 'text/xml')`, pure-JS sync `sha256Hex` + `crypto.randomUUID()`, `AndroidSiteSource` (delegating HTTP to Kotlin `SiteHttpClient`), `AndroidSiteStore` (delegating atomic file staging & SQLite transactions to Kotlin `LibraryDatabase`), and `androidSiteRender` (delegating L2/L3 JS rendering to Kotlin `SiteRenderHost`).

### 2.2 Unified `window.api` Contract

`src/mobile/nativeBridge.ts` implements the exact `window.api` methods already declared in `src/preload/index.ts` and `src/shared/types.ts`:
- Site lifecycle: `importSiteUrl`, `cancelSiteImport`, `resyncSite`, `cancelSiteSync`, `onSiteProgress`, `getSiteDeleteSummary`, `deleteSite`.
- Site assets: `cacheSiteAssets`, `cancelSiteAssetCache`.
- Site queries: `listDocSites`, `listSitePages`, `listSiteNavTrail`, `listSiteNavChildren`, `getSiteNeighbors`, `searchSiteChunks`, `getSiteTocSummary`.
- Owner-aware shared APIs updated to support `owner: 'site'`: `setDocumentFavorite`, `renameDocument`, `chooseCover`, `resetCover`, `readCover`, `setItemShelfGroups`, `listChatSessions`, `createChatSession`.

Because `window.api` matches Desktop identically, `src/renderer/src/hooks/useDocSite.ts` and `src/renderer/src/components/SiteNavigation.tsx` are reused directly in the mobile bundle without forking.

---

## 3. Android Native Host Design

### 3.1 SQLite Schema Upgrade to v6 (`LibraryDatabase.kt`)

Upgrade `SQLiteOpenHelper` version from `5` to `6`, maintaining lossless migration for existing v1–v5 installs:

1. **New Tables**:
   - `doc_sites (id PRIMARY KEY, title, profile_id, source_root UNIQUE, revision DEFAULT 0, display_title, is_favorite DEFAULT 0, scope_key, lazy_assets DEFAULT 0)`
   - `site_nav_nodes (site_id, node_key, parent_key, title, doc_id, fragment, PRIMARY KEY (site_id, node_key))` + indexes `idx_site_nav_children` and `idx_site_nav_target`.
   - `site_covers (site_id PRIMARY KEY, id, png BLOB)`.
   - `site_assets (site_id, stored, remote_url, kind CHECK ('site','origin','external'), mime, stamp, cached DEFAULT 0 CHECK (0,1,2), PRIMARY KEY (site_id, stored))` + index `idx_site_assets_pending`.
2. **`documents` Additions**:
   - Add columns `site_id`, `site_path`, `nav_order INTEGER NOT NULL DEFAULT 0`, `site_inputs TEXT`, `source_removed INTEGER NOT NULL DEFAULT 0`.
   - Add unique index `idx_site_path ON documents(site_id, site_path)` and `idx_site_order ON documents(site_id, nav_order) WHERE NOT source_removed`.
   - Scope `listDocuments()` to `WHERE site_id IS NULL`; `getDocument(id)` returns regular docs plus published site pages (`site_id IS NULL OR file_path IS NOT NULL`).
3. **`chat_sessions` Migration**:
   - Recreate `chat_sessions` during `oldVersion < 6` with nullable `doc_id`, nullable `site_id REFERENCES doc_sites(id) ON DELETE CASCADE`, and `CHECK ((doc_id IS NOT NULL) != (site_id IS NOT NULL))`, copying all existing rows intact and adding `idx_chat_sessions_site`.
   - Extend `listChatMessages` / `addChatMessage` / `listRecentChatMessages` to join `documents.title AS docTitle` when `session.site_id IS NOT NULL`.
4. **`shelf_group_items` Parity**:
   - Support `item_owner = 'site'` in `listShelfGroups` (filtering out deleted sites) and `setItemShelfGroups` (validating existence in `doc_sites`).
   - Delete `'site'` group links during `deleteSiteRecords`.
5. **Full-Site Search (`doc_chunks_fts` using FTS4 + CJK Bigrams)**:
   - Stock Android `android.database.sqlite` guarantees FTS4 across API 26–35 (unlike FTS5 which is absent on many Android 8–13 ROMs).
   - Create `CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts4(heading_path, content, cjk_bigrams, tokenize=unicode61)` (with graceful fallback to `LIKE` if FTS4 initialization ever fails on an exotic ROM).
   - Keep `doc_chunks_fts` synchronized via explicit `docid` matching `doc_chunks.rowid` inside `replaceChunks` and on `doc_chunks` deletion/cascade; backfill existing chunks during v5→v6 migration.
   - `searchSiteChunks(siteId, query, limit)`: mirrors Desktop's `SiteDatabase.searchSiteChunks` — tokenizes non-CJK words (len ≥ 2) and CJK bigrams, first injects up to 2 title-matched pages (`chunk_index = 0` ranked by title hit count), then queries `doc_chunks_fts MATCH ?` filtered to ready non-removed pages of `siteId`, ranking by heading match weight + token hit count.
   - `getSiteTocSummary(siteId, query)`: returns top-level nav titles (`LIMIT 18`) and up to 6 title-matched pages with full recursive breadcrumbs.
6. **Atomic Staging & Safe Deletion**:
   - `publishInitialPage` writes HTML to `files/<docId>.html.<uuid>.tmp`, renames atomically to `files/<docId>.html`, registers lazy assets, and updates `documents` + `doc_chunks` inside one SQLite transaction.
   - `publishSiteDelta` stages modified pages/assets under `files/.site-stage-<siteId>-<uuid>/`, validates revision concurrency (`revision = ?`), swaps files atomically, retires unreferenced assets, retains pages that still have notes/chat sessions as `source_removed = 1`, and cleans up orphaned stages on app startup (`recoverSiteStages`).
   - `deleteSiteRecords` computes `pageFiles`, `assetsDir`, and unreferenced `captures` and deletes files asynchronously after DB transaction commits.

### 3.2 SSRF-Safe HTTP Client (`SiteHttpClient.kt`)

- Native `HttpURLConnection` client executed on a bounded `ExecutorService` (`downloadSlots = 12` on mobile to keep memory/battery healthy) with per-request and per-task cancellation via `AtomicBoolean` + connection disconnect.
- **SSRF Protection**: Resolves all DNS A/AAAA records via `InetAddress.getAllByName` before connecting AND on every manual redirect hop (max 5 redirects, no automatic redirects). Blocks loopback, link-local, RFC1918 private, CGNAT `100.64.0.0/10`, multicast, unspecified, and IPv6 ULA/mapped-IPv4 private addresses. Allows a private origin **only** when it exactly matches the user-supplied `explicitLanOrigin` (matching Desktop `siteConnection.ts`).
- Supports `If-None-Match` / `If-Modified-Since` conditional GETs (`304 Not Modified`), transparent `gzip` decompression, response body size caps (HTML/XML 16 MB, images 20 MB), and structured error codes (`ENOENT` on 404/410) returned to the shared JS engine.

### 3.3 On-Demand & Batch Offline Image Cache (`SiteAssetCache.kt` + `MainActivity.kt`)

- **On-Demand Proxy**: In `MainActivity.serveUserAsset(rel)`, if `rel` matches `files/site-<siteId>-assets/<stored>` and the local file does not yet exist, delegate to `SiteAssetCache.fetchAssetOnDemand(siteId, stored)`:
  - Deduplicates concurrent in-flight requests per `(siteId, stored)`.
  - Looks up `site_assets` row (`remote_url`, `kind`, `siteRoot`); fetches via `SiteHttpClient` (enforcing same-origin/SSRF rules), validates image magic bytes, atomically writes to `files/site-<siteId>-assets/<stored>`, marks `cached = 1` with `mime` and `stamp`, and streams the bytes directly as `WebResourceResponse`.
  - Marks `cached = 2` on permanent 404/410/invalid-image errors so retries do not hammer dead URLs.
- **Batch Cache**: `site:cache-assets` downloads all `cached = 0` entries for `siteId` on a background IO pool (concurrency 6), checks cancellation flag between items, emits updated `DocSite` via `site:progress` every 250ms, and returns `{ site, cached, failed, remaining, cancelled }`.

### 3.4 Sandboxed Offscreen Renderer (`SiteRenderHost.kt`)

- Provides L2/L3 JS rendering for plugin `sites:profile` sites (`browser.mode: 'auto' | 'always' | 'probe'`).
- Creates an offscreen Android `WebView` (`1280x900` layout bounds) with `javaScriptEnabled = true`, `domStorageEnabled = false`, `databaseEnabled = false`, `allowFileAccess = false`, `allowContentAccess = false`, `CookieManager.setAcceptCookie(false)`, and `setAcceptThirdPartyCookies(wv, false)`.
- Serializes render requests through a single queue, recycles the WebView after 25 renders or 20s idle, enforces a 15s timeout and abort cancellation.
- **`shouldInterceptRequest` Sandbox**: Allows `data:`/`blob:` subresources only (never main frame), rejects credentials in URLs, enforces same-origin on main frame and `scopePrefix` on main-frame path, blocks cross-origin navigations in `shouldOverrideUrlLoading`, and validates every HTTP(S) host via `SiteHttpClient.isHostSafe` (with explicit LAN origin passthrough).
- Runs the same ready/settle/expand JavaScript probe as Desktop `siteBrowser.ts` (`readySelector`, `expandSelector`, `settleMs`) via `evaluateJavascript` and verifies `finalUrl` stays inside `scopeOrigin`.

### 3.5 Plugin `sites:profile` Support (`PluginStore.kt`)

- Add `"sites:profile"` to `ALLOWED_PERMISSIONS`.
- Validate optional `manifest.siteProfiles` (array of up to 16 safe relative `.json` paths; requires `"sites:profile"` in `permissions`).
- Add `listEnabledSiteProfiles()` reading each enabled plugin's profile JSON files, validating/normalizing them with the same rules as Desktop `pluginManager.ts`, and exposing them via native channel `plugin:list-site-profiles`.

### 3.6 Cross-Page AI Tutor (`LlmClient.kt`)

- Extend `streamTutor` to detect when a session belongs to a `DocSite` (`session.siteId != null`):
  - Queries `db.getDocSite(siteId)`, `db.getSiteBreadcrumb(siteId, activeDocId)`, `db.siteNeighbors(activeDocId)`, `db.getSiteTocSummary(siteId, question)`, current-page chunks (with `allowCurrentPageFullText` fallback when small), `db.searchSiteChunks(siteId, retrievalQuery, 8)`, and adjacent chunks (`chunkIndex - 1`, `chunkIndex + 1`) of retrieved hits.
  - Builds the system prompt, history checkpoint budget, and numbered `[原文 N]` evidence blocks matching Desktop `siteTutor.ts`, stamping every `DocumentEvidence` with `docId`, `docTitle`, `headingPath`, `chunkIndex`, and `siteRevision`.
  - Saves `chat_messages` with `doc_id = activeDocId` (the page where the user asked) under `session_id` (site-scoped), so switching pages never drops the active SSE stream or session history.

---

## 4. Mobile UI & Interaction Design

### 4.1 Bookshelf (`MobileBookshelf.tsx` & `MobileApp.tsx`)
- **Import Entry**: Tapping `+` opens a lightweight action sheet with two choices: 「导入本地文件」 and 「粘贴文档站链接…」.
- **Paste-Link Sheet**: Visual-first layout matching Desktop `BookshelfControls.tsx`: capability pills (`Sphinx` / `插件扩展` / `首页 URL`), URL input with Globe/Link icons, inline validation error row, live phase + progress bar (`queued` / `discover` / `page` / `asset` / `navigation`), and cancel button.
- **Unified Grid & Folders**: Feed both `docs` (`owner: 'document'`) and `sites` (`owner: 'site'`) into shared `filterShelfFoldersAndItems`. Site cards show cover (custom cover or HTML globe/format artwork), read-progress (`readPages/pageCount`), favorite heart, syncing/caching pill indicator, and support long-press drag into/out of folders.
- **Site Action Sheet & Covers**: Open, Sync / Cancel Sync, Cache Offline Images (with pending count) / Pause Cache, Manage Groups, Toggle Favorite, Rename, Choose/Reset Cover (extending `MainActivity.chooseCoverLauncher` target `kind` with `"site"` alongside `"doc"`/`"group"`), and Delete (loads `site:delete-summary` and displays pages/notes/sessions count before confirming). Add `html` (`文档站`) to mobile `FormatFilter` pills.

### 4.2 Reader & Site Navigation (`MobileReader.tsx` & `MobileFlowReader.tsx`)
- **Persistent Site Session Across Pages**: Mount `MobileReader` with `key={activeDoc.siteId ? \`site:${activeDoc.siteId}\` : activeDoc.id}`. Pass `activeSite`, `siteNeighbors`, `evidenceJumpTarget`, `onOpenSitePage`, `onOpenSiteSearchHit`, `onJumpToEvidence`, `onEvidenceJumpResult`, and `onActiveChunkChange`.
- **Site TOC + Search Drawer**: When reading a site page, the TOC bottom sheet displays a segmented toggle: 「站点目录」 (mounting shared `SiteNavigation.tsx` with mobile touch-friendly row sizing) and 「本页标题」 (existing in-page heading outline). Selecting a page or search hit navigates and closes the drawer.
- **`MobileFlowReader` Enhancements**:
  - Intercept clicks on `a[data-site-doc]` to jump directly to the target local `docId` + optional `#fragment`, and `a[href^="#"]` to scroll smoothly to in-page anchors.
  - Render a touch-friendly bottom `m-site-footer` bar with previous/next page buttons when `siteNeighbors` exist.
  - Track visible `chunkIndex` on scroll via `IntersectionObserver` / section offset to supply `activeChunkIndex` to the cross-page AI tutor.
  - Handle `evidenceJumpTarget` using shared `locateEvidenceInSections`: scroll to the matched block, flash a highlight ring, and resolve `{ ok: true }` or `{ ok: false, reason: 'removed' | 'changed' }` (showing a toast when the page/paragraph was removed in a later resync).
- **Plugins Sheet (`MobilePluginsSheet.tsx`)**: Render `sites:profile` permission label and 「文档站适配器」 category badge.

---

## 5. Error Handling & Edge Cases

- **Aborted Initial Import**: If the user cancels during first import before completion, clean up the partial `doc_sites` record and written page files cleanly (matching Desktop `importDocSite`).
- **Interrupted Resync**: Atomic staging ensures an aborted or failed resync leaves the previous published revision, notes, and chat sessions completely untouched; `recoverSiteStages` sweeps leftover stage directories on next launch.
- **Page Removed on Resync**: Pages with existing user notes or chat sessions are soft-deleted (`source_removed = 1`) instead of hard-deleted so user annotations are never lost.
- **Offline Reading**: Already-cached images load instantly from local storage; uncached lazy images degrade gracefully without breaking layout when offline, and can be pre-fetched via 「离线缓存图片」 before going offline.
- **SSRF & Redirect Safety**: Any redirect to a private/loopback IP (other than an explicit user-entered LAN origin) fails fast with a clear Chinese error message.

---

## 6. Verification & Testing Plan

1. **Shared Engine Tests (`tests/docsite.test.mjs`)**:
   - Keep all 7 existing Desktop DocSite tests passing without regressions.
   - Add Web-adapter tests exercising `src/shared/sites/` with `Uint8Array` + pure-JS SHA-256 + DOM adapter + in-memory `SiteStore` across Sphinx import, incremental resync, plugin `sites:profile` (L1 static + L2/L3 render callback), lazy asset registration, and cancellation cleanup.
2. **Android Native & Bridge Regression Tests (`tests/smoke.mjs`)**:
   - Assert `LibraryDatabase.kt` version 6 schema, v5→v6 migration (`doc_sites`, `site_nav_nodes`, `site_covers`, `site_assets`, `chat_sessions.site_id`, `doc_chunks_fts` FTS4 + `cjk_bigrams`), and `shelf_group_items` `'site'` owner handling.
   - Assert `SiteHttpClient.kt` SSRF IP checks, `SiteAssetCache.kt` on-demand + batch cache wiring in `MainActivity.shouldInterceptRequest`, `SiteRenderHost.kt` origin/SSRF sandbox, `PluginStore.kt` `sites:profile` permission + manifest validation, and `LlmClient.kt` site-scoped tutor context.
   - Assert `nativeBridge.ts` implements every `site:*` channel and `MobileApp` / `MobileBookshelf` / `MobileReader` / `MobileFlowReader` wire site reading, TOC, search, and cross-page evidence jumps.
3. **Build Gates**:
   - `npm run typecheck` (exit 0)
   - `npm test` (all smoke + docsite tests passing)
   - `npm run build` (Desktop Electron production build green)
   - `npm run build:android` (Android release-signed APK builds with `BUILD SUCCESSFUL`)
