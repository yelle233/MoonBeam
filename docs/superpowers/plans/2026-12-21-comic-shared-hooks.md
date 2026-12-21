# Comic Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Share discovery, preview and import behavior across both clients and cover #87 through #91 with user-driven regression tests.

**Architecture:** Keep UI markup and navigation on each platform. Keep React logic beside `useDocSite`, using the existing `window.api` bridge. Exercise the real views via React and linkedom.

**Tech Stack:** TypeScript, React 19, Node test, Vite 6, linkedom.

## Global Constraints

- No new packages, no changes to native bridges, database, reader or developer server. Leave #86 out.
- No publishing, no issue edits. Preserve independent parallel test files and existing unrelated coverage.

---

### Task 1: Isolate test loaders

Files: `tests/testHelpers.mjs`, `tests/smoke.mjs`, `tests/docsite.test.mjs`, `tests/comic.test.mjs`, `tests/comicSources.test.mjs`.

- [ ] Start two loaders, observe listening attempts for 24678 via `net.Server.prototype.listen`. Require `assert.equal(attempts, 0)` and close both loaders. The old middleware configuration should fail.
- [ ] Share these helpers, retaining per-test plugin stubs and SSR options:

```js
export function createTestServer(options = {}) {
  return createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    ...options,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }
  })
}
export function readSource(relativePath) {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}
```

- [ ] Use `node --test --test-name-pattern='Vite test loaders' tests/comicSources.test.mjs` to verify no listener; keep the normal development server intact. Review and commit as `test: isolate Vite loaders and share source reading`.

### Task 2: Isolate imports and report download results

Files: `tests/comicDiscovery.test.mjs`, `package.json`, `src/renderer/src/hooks/useComicImport.ts`, `src/renderer/src/components/ComicOpdsInlinePanel.tsx`, `src/mobile/components/MobileComicOpdsInlinePanel.tsx`.

- [ ] With `createTestServer({ esbuild: { jsx: 'automatic' } })`, `createRoot`, `act` and stubbed bridge methods mount both clients. Click A, add it, return to root, visit B. Require `assert.ok(button('加入书架'))` and `assert.deepEqual(opened, ['B'])` after importing and opening B. Exercise failed, cancelled, partial, retry and success results. Require `assert.equal(imports, 1)` after retry, and verify listener disposal.
- [ ] Run `node --test --test-name-pattern='OPDS' tests/comicDiscovery.test.mjs` and confirm failures against the original UI.
- [ ] Implement `useComicImport` with per-work state, one progress listener per download, stale result guards, and retry using the existing document. Share the following decision order between OPDS and preview:

```ts
const message = result.cancelled
  ? `已取消下载，已缓存 ${result.cached} 页`
  : result.failed > 0
    ? `已缓存 ${result.cached} 页，失败 ${result.failed} 页`
    : '已离线下载'
```

- [ ] Re-run the OPDS command and require all selected cases green. Review and commit as `fix: scope OPDS imports and handle incomplete downloads`.

### Task 3: Share discovery and preview

Files: `src/renderer/src/hooks/useComicDiscovery.ts`, `src/renderer/src/hooks/useComicPreview.ts`, `src/renderer/src/App.tsx`, `src/renderer/src/components/Bookshelf.tsx`, `src/renderer/src/components/ComicDiscoverView.tsx`, `src/mobile/MobileApp.tsx`, `src/mobile/components/MobileComicDiscoverView.tsx`, `tests/comicDiscovery.test.mjs`, `tests/comicSources.test.mjs`.

- [ ] Run `node --test tests/comicDiscovery.test.mjs` with both real views. Assert `assert.deepEqual(calls, [['custom:test', 'hot', 1]])` on entry, unchanged counts across unmodified switches, one list refresh on plugin revision and `assert.equal(image.getAttribute('src'), detailThumbnail)` after selecting a result. Exercise stale responses and Suwayomi scope plus download feedback. Confirm the regressions before changing production code.
- [ ] Route explicit plugin changes through a numeric `pluginRevision` prop. In `useComicDiscovery` derive a valid tab before browsing, without changing effect inputs during the request:

```ts
const activeTabId = tabs.some(tab => tab.id === requestedTabId) ? requestedTabId : tabs[0]?.id ?? ''
```

- [ ] In `useComicPreview` select `const previewThumb = detailThumb ?? listThumb`, retain scoped requests and close invalidation, and reuse `useComicImport`. Replace affected string checks with the behavior tests, retaining separate platform UI and back actions.
- [ ] Require `node --test tests/comicDiscovery.test.mjs`, `npm run typecheck`, `npm test` and `git diff --check` to pass without WebSocket port errors. Review and commit as `refactor: share comic discovery and preview across clients`.
