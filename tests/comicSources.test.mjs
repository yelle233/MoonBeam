import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { createServer } from 'vite'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')

function createModuleLoader() {
  return createServer({
    root: REPO_ROOT,
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
}

test('PLUGIN_PERMISSION_META and ALL_PLUGIN_PERMISSIONS include comics:source and validatePluginManifest enforces comicSources permission', async () => {
  const server = await createModuleLoader()
  try {
    const {
      ALL_PLUGIN_PERMISSIONS,
      PLUGIN_PERMISSION_META,
      validatePluginManifest
    } = await server.ssrLoadModule('/src/shared/plugins.ts')

    assert.equal(ALL_PLUGIN_PERMISSIONS.has('comics:source'), true)
    const meta = PLUGIN_PERMISSION_META['comics:source']
    assert.ok(meta, 'comics:source metadata must exist')
    assert.equal(meta.label, '在线漫画图源扩展')
    assert.match(meta.description, /adapter\.js/)
    assert.match(meta.description, /沙盒|隔离/)

    // Backward compatibility: legacy plugin without comicSources still passes
    const legacyRes = validatePluginManifest({
      id: 'legacy-plugin',
      name: 'Legacy',
      version: '1.0.0',
      permissions: ['ui:commands']
    })
    assert.equal(legacyRes.ok, true)

    // Declaring comicSources without comics:source permission fails
    const missingPerm = validatePluginManifest({
      id: 'comic-src-no-perm',
      name: 'No Perm',
      version: '1.0.0',
      permissions: ['sites:profile'],
      comicSources: ['sources/demo.json']
    })
    assert.equal(missingPerm.ok, false)

    // Unsafe comicSources paths or non-json extensions fail
    assert.equal(
      validatePluginManifest({
        id: 'comic-src-bad-path',
        name: 'Bad Path',
        version: '1.0.0',
        permissions: ['comics:source'],
        comicSources: ['../evil.json']
      }).ok,
      false
    )
    assert.equal(
      validatePluginManifest({
        id: 'comic-src-bad-ext',
        name: 'Bad Ext',
        version: '1.0.0',
        permissions: ['comics:source'],
        comicSources: ['sources/demo.js']
      }).ok,
      false
    )

    // Exceeding 16 comicSources fails
    const tooMany = Array.from({ length: 17 }, (_, idx) => `sources/s${idx}.json`)
    assert.equal(
      validatePluginManifest({
        id: 'comic-src-many',
        name: 'Too Many',
        version: '1.0.0',
        permissions: ['comics:source'],
        comicSources: tooMany
      }).ok,
      false
    )

    // Valid comicSources with comics:source permission succeeds and deduplicates/normalizes
    const valid = validatePluginManifest({
      id: 'comic-src-ok',
      name: 'Valid Comic Source',
      version: '1.2.3',
      permissions: ['comics:source'],
      comicSources: ['sources\\demo.json', 'sources/demo.json', 'sources/other.json']
    })
    assert.equal(valid.ok, true)
    assert.deepEqual(valid.manifest.comicSources, ['sources/demo.json', 'sources/other.json'])
  } finally {
    await server.close()
  }
})

test('validateComicSourceProfile validates id, urlPatterns, adapter, and optional authFields', async () => {
  const server = await createModuleLoader()
  try {
    const { validateComicSourceProfile } = await server.ssrLoadModule('/src/shared/plugins.ts')

    assert.equal(typeof validateComicSourceProfile, 'function')

    // Valid minimal profile
    const minimal = validateComicSourceProfile({
      id: 'mangadex.org',
      urlPatterns: ['^https://mangadex\\.org/title/'],
      adapter: 'adapters/mangadex.js'
    })
    assert.equal(minimal.ok, true)
    assert.equal(minimal.profile.id, 'mangadex.org')
    assert.deepEqual(minimal.profile.urlPatterns, ['^https://mangadex\\.org/title/'])
    assert.equal(minimal.profile.adapter, 'adapters/mangadex.js')

    // Valid full profile with authFields & optional metadata
    const full = validateComicSourceProfile({
      id: 'custom_source-1',
      name: 'Custom Source',
      urlPatterns: ['^https://example\\.com/comic/\\d+', '^https://m\\.example\\.com/comic/\\d+'],
      adapter: 'adapters\\custom.js',
      authFields: [
        { key: 'cookie', label: 'Cookie', type: 'password', secret: true, required: false },
        { key: 'token', label: 'API Token', placeholder: 'Bearer ...' }
      ],
      defaultDirection: 'rtl',
      rateLimitMs: 300,
      headers: { Referer: 'https://example.com/' }
    })
    assert.equal(full.ok, true)
    assert.equal(full.profile.name, 'Custom Source')
    assert.equal(full.profile.adapter, 'adapters/custom.js')
    assert.equal(full.profile.authFields.length, 2)
    assert.equal(full.profile.defaultDirection, 'rtl')
    assert.equal(full.profile.rateLimitMs, 300)

    // Invalid objects
    assert.equal(validateComicSourceProfile(null).ok, false)
    assert.equal(validateComicSourceProfile([]).ok, false)

    // Invalid id
    assert.equal(
      validateComicSourceProfile({
        id: 'BadUpper',
        urlPatterns: ['^https://a\\.com/'],
        adapter: 'adapters/a.js'
      }).ok,
      false
    )
    assert.equal(
      validateComicSourceProfile({
        id: 'x',
        urlPatterns: ['^https://a\\.com/'],
        adapter: 'adapters/a.js'
      }).ok,
      false
    )

    // Invalid urlPatterns: missing, empty, > 16, invalid regex
    assert.equal(
      validateComicSourceProfile({
        id: 'no-patterns',
        adapter: 'adapters/a.js'
      }).ok,
      false
    )
    assert.equal(
      validateComicSourceProfile({
        id: 'empty-patterns',
        urlPatterns: [],
        adapter: 'adapters/a.js'
      }).ok,
      false
    )
    assert.equal(
      validateComicSourceProfile({
        id: 'too-many-patterns',
        urlPatterns: Array.from({ length: 17 }, (_, i) => `^https://s${i}\\.example\\.com/`),
        adapter: 'adapters/a.js'
      }).ok,
      false
    )
    assert.equal(
      validateComicSourceProfile({
        id: 'bad-regex',
        urlPatterns: ['[unclosed-group'],
        adapter: 'adapters/a.js'
      }).ok,
      false
    )

    // Invalid adapter paths
    assert.equal(
      validateComicSourceProfile({
        id: 'no-adapter',
        urlPatterns: ['^https://a\\.com/']
      }).ok,
      false
    )
    assert.equal(
      validateComicSourceProfile({
        id: 'traversal-adapter',
        urlPatterns: ['^https://a\\.com/'],
        adapter: '../evil.js'
      }).ok,
      false
    )
    assert.equal(
      validateComicSourceProfile({
        id: 'ts-adapter',
        urlPatterns: ['^https://a\\.com/'],
        adapter: 'adapters/a.ts'
      }).ok,
      false
    )

    // Invalid authFields (duplicate key / invalid type)
    assert.equal(
      validateComicSourceProfile({
        id: 'dup-auth',
        urlPatterns: ['^https://a\\.com/'],
        adapter: 'adapters/a.js',
        authFields: [
          { key: 'cookie', label: 'Cookie 1' },
          { key: 'cookie', label: 'Cookie 2' }
        ]
      }).ok,
      false
    )
    assert.equal(
      validateComicSourceProfile({
        id: 'bad-auth-type',
        urlPatterns: ['^https://a\\.com/'],
        adapter: 'adapters/a.js',
        authFields: [{ key: 'cookie', label: 'Cookie', type: 'file' }]
      }).ok,
      false
    )
  } finally {
    await server.close()
  }
})

test('Stage 2 shared comic types, BanduApi contracts, and Stage 1 backward compatibility typecheck cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-stage2-types-'))
  try {
    const probePath = path.join(tmpDir, 'contract-probe.ts')
    const sharedTypesPath = path.join(REPO_ROOT, 'src/shared/types.ts')
    const sharedPluginsPath = path.join(REPO_ROOT, 'src/shared/plugins.ts')

    fs.writeFileSync(
      probePath,
      `
import type {
  BanduApi,
  ComicCacheProgressEvent,
  ComicCacheResult,
  ComicCacheStats,
  ComicChapter,
  ComicChapterPagesResult,
  ComicImportUrlResult,
  ComicManifest,
  ComicPageLocator,
  ComicSourceAuthField,
  ComicSourceAuthMeta,
  ComicSourceProfile,
  ComicSourceSummary,
  ComicSyncResult,
  DocumentAnchor,
  PluginManifest
} from ${JSON.stringify(sharedTypesPath.replace(/\.ts$/, ''))}

// Stage 1 backward compatibility
const stage1Locator: ComicPageLocator = { kind: 'remote', url: 'https://img.example/1.jpg', cacheKey: 'k1' }
const stage1Chapter: ComicChapter = {
  id: 'ch-1',
  index: 0,
  title: 'Ch 1',
  startPage: 1,
  pageCount: 10,
  remoteUrl: 'https://example.com/ch/1',
  cached: false
}
const stage1Manifest: ComicManifest = {
  v: 1,
  sourceKind: 'site',
  chapters: [stage1Chapter],
  pages: [{ index: 1, chapterId: 'ch-1', name: '001.jpg', mime: 'image/jpeg', locator: stage1Locator }],
  sourceMeta: {
    sourceUrl: 'https://example.com/comic/1',
    sourcePluginId: 'demo',
    remoteId: 'r1',
    lastSyncedAt: 1000
  }
}
const stage1Anchor: DocumentAnchor = {
  kind: 'comic',
  pageNumber: 1,
  rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }]
}

// Stage 2 extensions
const stage2Locator: ComicPageLocator = {
  kind: 'remote',
  url: 'https://img.example/2.jpg',
  headers: { Referer: 'https://example.com/' },
  cachedFile: 'cache/ch-1/002.jpg',
  mime: 'image/jpeg',
  byteSize: 12345,
  cacheKey: 'k2'
}
const stage2Chapter: ComicChapter = {
  ...stage1Chapter,
  remoteId: 'rc-1',
  sourceUrl: 'https://example.com/ch/1',
  updatedAt: 2000,
  pagesLoaded: true,
  cachedCount: 1
}
const stage2Manifest: ComicManifest = {
  ...stage1Manifest,
  chapters: [stage2Chapter],
  sourceMeta: {
    sourceUrl: 'https://example.com/comic/1',
    sourcePluginId: 'demo',
    remoteId: 'r1',
    lastSyncedAt: 2000,
    author: 'Author',
    description: 'Desc',
    coverUrl: 'https://example.com/cover.jpg',
    newChapterCount: 2,
    etag: '"v2"',
    headers: { Cookie: 'a=b' }
  }
}
const stage2Anchor: DocumentAnchor = {
  ...stage1Anchor,
  chapterId: 'ch-1'
}

const pluginManifest: PluginManifest = {
  id: 'demo-plugin',
  name: 'Demo',
  version: '1.0.0',
  description: '',
  author: 'test',
  permissions: ['comics:source'],
  comicSources: ['sources/demo.json']
}

const authField: ComicSourceAuthField = { key: 'cookie', label: 'Cookie', secret: true }
const sourceProfile: ComicSourceProfile = {
  id: 'demo',
  name: 'Demo Source',
  urlPatterns: ['^https://example\\.com/'],
  adapter: 'adapters/demo.js',
  authFields: [authField]
}

async function checkApi(api: BanduApi) {
  const sources: ComicSourceSummary[] = await api.listComicSources()
  const authMeta: ComicSourceAuthMeta = await api.getComicSourceAuthMeta(sources[0].id)
  const savedMeta: ComicSourceAuthMeta = await api.saveComicSourceAuth(authMeta.sourceId, { cookie: 'x' })
  const imported: ComicImportUrlResult = await api.importComicUrl('https://example.com/1', savedMeta.sourceId)
  const synced: ComicSyncResult = await api.syncComicSource(imported.doc.id)
  const pagesRes: ComicChapterPagesResult = await api.ensureComicChapterPages(synced.docId, 'ch-1')
  const dlRes: ComicCacheResult = await api.downloadComicChapters(synced.docId, [pagesRes.chapter.id])
  await api.cancelComicDownload(dlRes.docId)
  const stats: ComicCacheStats = await api.getComicCacheStats(dlRes.docId)
  const cleared: ComicCacheStats = await api.clearComicCache(stats.docId)
  const unsub: () => void = api.onComicCacheProgress((ev: ComicCacheProgressEvent) => {
    void ev.phase
  })
  unsub()
  void stage2Locator
  void stage2Manifest
  void stage2Anchor
  void pluginManifest
  void sourceProfile
  void cleared
}
void checkApi
`,
      'utf8'
    )

    const program = ts.createProgram([probePath, sharedTypesPath, sharedPluginsPath], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: []
    })

    const diagnostics = ts.getPreEmitDiagnostics(program)
    const formatted = diagnostics.map((d) => {
      const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n')
      if (d.file && d.start !== undefined) {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start)
        return `${path.basename(d.file.fileName)}:${line + 1}:${character + 1} ${msg}`
      }
      return msg
    })
    assert.deepEqual(formatted, [], `Expected zero TypeScript errors, got:\n${formatted.join('\n')}`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
