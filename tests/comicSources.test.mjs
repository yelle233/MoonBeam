import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import zlib from 'node:zlib'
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
      id: 'example.test',
      urlPatterns: ['^https://example\\.test/title/'],
      adapter: 'adapters/example.js'
    })
    assert.equal(minimal.ok, true)
    assert.equal(minimal.profile.id, 'example.test')
    assert.deepEqual(minimal.profile.urlPatterns, ['^https://example\\.test/title/'])
    assert.equal(minimal.profile.adapter, 'adapters/example.js')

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

async function loadComicSourceModules(server) {
  const platformMod = await server.ssrLoadModule('/src/shared/sites/platform.ts')
  const typesMod = await server.ssrLoadModule('/src/shared/comics/types.ts')
  const builtinMod = await server.ssrLoadModule('/src/shared/comics/builtinSources.ts')
  const pluginMod = await server.ssrLoadModule('/src/shared/comics/pluginSource.ts')
  const mergeMod = await server.ssrLoadModule('/src/shared/comics/manifestMerge.ts')
  const registryMod = await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')
  const { parseHTML, DOMParser } = await import('linkedom')

  const platform = {
    parseHtml: (html) => parseHTML(html).document,
    parseXml: (xml) => new DOMParser().parseFromString(xml, 'text/xml'),
    sha256Hex: platformMod.sha256Hex,
    decodeUtf8: platformMod.decodeUtf8,
    encodeUtf8: platformMod.encodeUtf8,
    decodeBase64: platformMod.decodeBase64
  }

  return { ...typesMod, ...builtinMod, ...pluginMod, ...mergeMod, ...registryMod, platform }
}

test('builtin:comic-feed supports eager & lazy chapters, auth headers, and rejects invalid payloads', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const requests = []
    const http = {
      async request(req) {
        requests.push(req)
        if (req.url === 'https://comics.example.com/series/eager.json') {
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'application/json' },
            bodyText: JSON.stringify({
              moonbeamComicFeed: 1,
              remoteId: 's-eager',
              title: 'Eager Series',
              author: 'Alice',
              coverUrl: '../covers/s1.jpg',
              chapters: [
                {
                  remoteId: 'c1',
                  title: 'Chapter 1',
                  pages: [
                    { url: 'pages/001.jpg', width: 800, height: 1200 },
                    'pages/002.png'
                  ]
                }
              ]
            })
          }
        }
        if (req.url === 'https://comics.example.com/series/lazy.json') {
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'application/json' },
            bodyText: JSON.stringify({
              moonbeamComicFeed: 1,
              title: 'Lazy Series',
              chapters: [
                { remoteId: 'c1', title: 'Ch 1', pagesUrl: 'chapters/1.json' },
                { remoteId: 'c2', title: 'Ch 2', pages: [{ url: 'https://cdn.example.com/c2-1.webp' }] }
              ]
            })
          }
        }
        if (req.url === 'https://comics.example.com/series/chapters/1.json') {
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'application/json' },
            bodyText: JSON.stringify({
              pages: [{ url: '../imgs/c1-1.jpg' }, { url: '../imgs/c1-2.jpg' }]
            })
          }
        }
        if (req.url === 'https://comics.example.com/series/bad.json') {
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'application/json' },
            bodyText: JSON.stringify({ moonbeamComicFeed: 2, title: 'Bad', chapters: 'nope' })
          }
        }
        return { status: 404, url: req.url, headers: {}, bodyText: 'Not found' }
      }
    }

    const ctx = mods.createComicSourceContext({
      platform: mods.platform,
      http,
      getAuth: () => ({ apiKey: 'secret-token' })
    })

    const feedSource = await mods.resolveComicSource({
      url: 'https://comics.example.com/series/eager.json',
      pluginSources: [],
      ctx
    })
    assert.equal(feedSource.id, 'builtin:comic-feed')

    const eagerSeries = await feedSource.fetchSeries('https://comics.example.com/series/eager.json', ctx)
    assert.equal(eagerSeries.title, 'Eager Series')
    assert.equal(eagerSeries.coverUrl, 'https://comics.example.com/covers/s1.jpg')
    assert.equal(eagerSeries.chapters[0].pages.length, 2)
    assert.equal(eagerSeries.chapters[0].pages[0].url, 'https://comics.example.com/series/pages/001.jpg')
    assert.equal(eagerSeries.chapters[0].pages[1].url, 'https://comics.example.com/series/pages/002.png')
    assert.equal(requests[0].headers?.Authorization, 'Bearer secret-token')

    const lazySeries = await feedSource.fetchSeries('https://comics.example.com/series/lazy.json', ctx)
    const lazyManifest = mods.buildRemoteComicManifest({
      sourceUrl: 'https://comics.example.com/series/lazy.json',
      sourceId: feedSource.id,
      series: lazySeries
    })
    assert.equal(lazyManifest.chapters[0].pagesLoaded, false)
    assert.equal(lazyManifest.chapters[1].pagesLoaded, true)
    assert.equal(lazyManifest.pages.length, 1)

    const ch1Pages = await feedSource.fetchChapterPages(
      lazyManifest.chapters[0],
      'https://comics.example.com/series/lazy.json',
      ctx
    )
    assert.deepEqual(
      ch1Pages.map((p) => p.url),
      ['https://comics.example.com/series/imgs/c1-1.jpg', 'https://comics.example.com/series/imgs/c1-2.jpg']
    )

    await assert.rejects(
      () => feedSource.fetchSeries('https://comics.example.com/series/bad.json', ctx),
      (err) => err?.code === 'ERR_NOT_SUPPORTED'
    )
  } finally {
    await server.close()
  }
})

test('builtin:opds-pse expands {pageNumber} 0-based over 0..count-1 and substitutes {maxWidth} with 4096', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const feed = (href) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>urn:demo:series:63</id>
  <title>Demo Series</title>
  <entry>
    <id>urn:demo:book:1</id>
    <title>Vol 1</title>
    <link rel="http://vaemendis.net/opds-pse/stream" href="${href}" type="image/jpeg" pse:count="3"/>
  </entry>
</feed>`
    const seriesFor = async (href) => {
      const ctx = mods.createComicSourceContext({
        platform: mods.platform,
        http: {
          request: async (req) => ({ status: 200, url: req.url, headers: {}, bodyText: feed(href) })
        },
        getAuth: () => ({})
      })
      return mods.opdsPseSource.fetchSeries('https://demo.example/opds/v1.2/series/63', ctx)
    }

    const plain = await seriesFor('https://demo.example/opds/v1.2/books/1/pages/{pageNumber}')
    assert.deepEqual(
      plain.chapters[0].pages.map((p) => p.url),
      [
        'https://demo.example/opds/v1.2/books/1/pages/0',
        'https://demo.example/opds/v1.2/books/1/pages/1',
        'https://demo.example/opds/v1.2/books/1/pages/2'
      ]
    )

    const withWidth = await seriesFor('https://demo.example/opds/v1.2/books/1/pages/%7BpageNumber%7D?maxWidth=%7BmaxWidth%7D')
    assert.deepEqual(
      withWidth.chapters[0].pages.map((p) => p.url),
      [
        'https://demo.example/opds/v1.2/books/1/pages/0?maxWidth=4096',
        'https://demo.example/opds/v1.2/books/1/pages/1?maxWidth=4096',
        'https://demo.example/opds/v1.2/books/1/pages/2?maxWidth=4096'
      ]
    )
    assert.deepEqual(withWidth.chapters[0].pages.map((p) => p.name), ['page-0001', 'page-0002', 'page-0003'])

    const withBracesWidth = await seriesFor('https://demo.example/opds/v1.2/books/1/pages/{pageNumber}?maxWidth={maxWidth}')
    assert.equal(withBracesWidth.chapters[0].pages[2].url, 'https://demo.example/opds/v1.2/books/1/pages/2?maxWidth=4096')
  } finally {
    await server.close()
  }
})

test('builtin:opds-pse parses Komga Atom XML, expands {pageNumber} template 0..count-1, and sends Basic auth', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const komgaXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>urn:komga:series:42</id>
  <title>Komga Test Series</title>
  <subtitle>Great comic</subtitle>
  <author><name>Komga Author</name></author>
  <link rel="http://opds-spec.org/image" href="/opds/v1.2/series/42/thumbnail" type="image/jpeg"/>
  <entry>
    <id>urn:komga:book:101</id>
    <title>Volume 1</title>
    <updated>2026-01-02T03:04:05Z</updated>
    <link rel="http://vaemendis.net/opds-pse/stream" href="/opds/v1.2/books/101/pages/{pageNumber}" type="image/jpeg" pse:count="3"/>
  </entry>
</feed>`

    const seenHeaders = []
    const ctx = mods.createComicSourceContext({
      platform: mods.platform,
      http: {
        async request(req) {
          seenHeaders.push(req.headers)
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'application/atom+xml' },
            bodyText: komgaXml
          }
        }
      },
      getAuth: () => ({ username: 'reader', password: 'pw!' })
    })

    const opdsSource = await mods.resolveComicSource({
      url: 'https://komga.example.com/opds/v1.2/series/42',
      pluginSources: [],
      ctx
    })
    assert.equal(opdsSource.id, 'builtin:opds-pse')

    const series = await opdsSource.fetchSeries('https://komga.example.com/opds/v1.2/series/42', ctx)
    assert.equal(series.remoteId, 'urn:komga:series:42')
    assert.equal(series.title, 'Komga Test Series')
    assert.equal(series.author, 'Komga Author')
    assert.equal(series.description, 'Great comic')
    assert.equal(series.coverUrl, 'https://komga.example.com/opds/v1.2/series/42/thumbnail')
    assert.equal(series.chapters.length, 1)
    assert.deepEqual(
      series.chapters[0].pages.map((p) => p.url),
      [
        'https://komga.example.com/opds/v1.2/books/101/pages/0',
        'https://komga.example.com/opds/v1.2/books/101/pages/1',
        'https://komga.example.com/opds/v1.2/books/101/pages/2'
      ]
    )
    assert.equal(seenHeaders[0]?.Authorization, `Basic ${Buffer.from('reader:pw!').toString('base64')}`)
  } finally {
    await server.close()
  }
})

test('pluginSource compiles sandboxed adapter, blocks host globals, and surfaces ERR_CHALLENGE_REQUIRED', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)

    assert.equal(
      mods.detectChallengeResponse(403, { 'CF-Mitigated': 'challenge' }, '<html></html>')?.code,
      'ERR_CHALLENGE_REQUIRED'
    )
    assert.equal(
      mods.detectChallengeResponse(503, {}, '<title>Attention Required! | Cloudflare</title>')?.code,
      'ERR_CHALLENGE_REQUIRED'
    )
    assert.equal(
      mods.detectChallengeResponse(200, {}, '<form><div class="g-recaptcha" data-sitekey="x"></div></form>')?.code,
      'ERR_CHALLENGE_REQUIRED'
    )
    assert.equal(mods.detectChallengeResponse(200, {}, '{"moonbeamComicFeed":1}'), null)

    const adapterCode = `
      "use strict";
      module.exports = {
        match(url) {
          return url.includes('/comic/');
        },
        async fetchSeries(url, ctx) {
          const globalsLeaked = [
            typeof process,
            typeof require,
            typeof global,
            typeof globalThis,
            typeof window,
            typeof document,
            typeof fetch,
            typeof XMLHttpRequest,
            typeof WebSocket,
            typeof localStorage,
            typeof eval,
            typeof Function
          ].some((t) => t !== 'undefined');
          if (globalsLeaked) {
            throw new Error('HOST_GLOBAL_LEAKED');
          }
          const res = await ctx.fetchText(url);
          const doc = ctx.parseHtml(res.text);
          const title = doc.querySelector('h1').textContent.trim();
          const auth = ctx.getAuth();
          return {
            title: title + ':' + (auth.cookie || '') + ':' + ctx.encodeBase64('ok'),
            chapters: [
              { remoteId: 'ch1', title: 'Ep 1', sourceUrl: ctx.resolveUrl(url, 'ch/1') }
            ]
          };
        },
        async fetchChapterPages(chapter, seriesUrl, ctx) {
          const res = await ctx.fetchJson(chapter.sourceUrl);
          return res.data.imgs.map((u) => ({ url: ctx.resolveUrl(seriesUrl, u) }));
        }
      };
    `

    let mode = 'normal'
    const ctx = mods.createComicSourceContext({
      platform: mods.platform,
      http: {
        async request(req) {
          if (mode === 'challenge') {
            return {
              status: 403,
              url: req.url,
              headers: { 'cf-mitigated': 'challenge' },
              bodyText: '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>'
            }
          }
          if (req.url.endsWith('/ch/1')) {
            return {
              status: 200,
              url: req.url,
              headers: { 'content-type': 'application/json' },
              bodyText: JSON.stringify({ imgs: ['/img/1.jpg', '/img/2.jpg'] })
            }
          }
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'text/html' },
            bodyText: '<html><body><h1>Sandboxed Manga</h1></body></html>'
          }
        }
      },
      getAuth: () => ({ cookie: 'sid=123' }),
      renderPage: async (req) => ({ html: '<div></div>', finalUrl: req.url })
    })

    const pluginEntry = {
      pluginId: 'demo-plugin',
      enabled: true,
      profile: {
        id: 'sandbox.demo',
        name: 'Sandbox Demo',
        urlPatterns: ['^https://sandbox\\.example\\.com/comic/'],
        adapter: 'adapters/demo.js',
        adapterCode,
        authFields: [{ key: 'cookie', label: 'Cookie', secret: true }]
      }
    }

    const source = await mods.resolveComicSource({
      url: 'https://sandbox.example.com/comic/99',
      pluginSources: [pluginEntry],
      ctx
    })
    assert.equal(source.id, 'sandbox.demo')

    const series = await source.fetchSeries('https://sandbox.example.com/comic/99', ctx)
    assert.equal(series.title, 'Sandboxed Manga:sid=123:b2s=')

    const pages = await source.fetchChapterPages(
      { id: 'ch-1', remoteId: 'ch1', title: 'Ep 1', sourceUrl: series.chapters[0].sourceUrl },
      'https://sandbox.example.com/comic/99',
      ctx
    )
    assert.deepEqual(
      pages.map((p) => p.url),
      ['https://sandbox.example.com/img/1.jpg', 'https://sandbox.example.com/img/2.jpg']
    )

    mode = 'challenge'
    await assert.rejects(
      () => source.fetchSeries('https://sandbox.example.com/comic/99', ctx),
      (err) => err?.code === 'ERR_CHALLENGE_REQUIRED'
    )

    await assert.rejects(
      () => ctx.fetchText('file:///etc/passwd'),
      (err) => err?.code === 'ERR_OUT_OF_SCOPE'
    )
  } finally {
    await server.close()
  }
})

test('applyChapterPagesToManifest shifts later pages with accurate pageRemap and enforces MAX_COMIC_PAGES', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)

    const initialManifest = mods.buildRemoteComicManifest({
      sourceUrl: 'https://example.com/feed.json',
      sourceId: 'builtin:comic-feed',
      series: {
        title: 'Remap Test',
        chapters: [
          { remoteId: 'c1', title: 'Chapter 1', pagesUrl: 'https://example.com/c1.json' },
          {
            remoteId: 'c2',
            title: 'Chapter 2',
            pages: [
              { url: 'https://example.com/c2/1.jpg' },
              { url: 'https://example.com/c2/2.jpg' },
              { url: 'https://example.com/c2/3.jpg' }
            ]
          },
          {
            remoteId: 'c3',
            title: 'Chapter 3',
            pages: [
              { url: 'https://example.com/c3/1.jpg' },
              { url: 'https://example.com/c3/2.jpg' }
            ]
          }
        ]
      }
    })

    assert.equal(initialManifest.chapters[0].pagesLoaded, false)
    assert.equal(initialManifest.chapters[1].startPage, 1)
    assert.equal(initialManifest.chapters[2].startPage, 4)

    const applied = mods.applyChapterPagesToManifest(
      initialManifest,
      initialManifest.chapters[0].id,
      [
        { url: 'https://example.com/c1/1.jpg' },
        { url: 'https://example.com/c1/2.jpg' },
        { url: 'https://example.com/c1/3.jpg' },
        { url: 'https://example.com/c1/4.jpg' }
      ]
    )

    assert.equal(applied.chapter.pagesLoaded, true)
    assert.equal(applied.chapter.startPage, 1)
    assert.equal(applied.chapter.pageCount, 4)
    assert.equal(applied.manifest.chapters[1].startPage, 5)
    assert.equal(applied.manifest.chapters[2].startPage, 8)
    assert.equal(applied.manifest.pages.length, 9)
    assert.deepEqual(applied.pageRemap, { 1: 5, 2: 6, 3: 7, 4: 8, 5: 9 })

    const tooManyPages = Array.from({ length: 5001 }, (_, i) => ({
      url: `https://example.com/big/${i + 1}.jpg`
    }))
    assert.throws(
      () => mods.applyChapterPagesToManifest(initialManifest, initialManifest.chapters[0].id, tooManyPages),
      (err) => err?.code === 'ERR_LIMIT_EXCEEDED'
    )
  } finally {
    await server.close()
  }
})

test('mergeSyncedComicManifest keeps stable chapter IDs & cachedFile locators, and sourceRegistry enforces URL rules', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)

    const base = mods.buildRemoteComicManifest({
      sourceUrl: 'https://example.com/feed.json',
      sourceId: 'builtin:comic-feed',
      series: {
        title: 'Sync Test',
        chapters: [
          {
            remoteId: 'rid-1',
            title: 'Ch 1',
            pages: [{ url: 'https://example.com/1/1.jpg' }]
          },
          {
            title: 'Ch 2',
            sourceUrl: 'https://example.com/ch2.json',
            pages: [{ url: 'https://example.com/2/1.jpg' }]
          },
          {
            title: '  Extra   Chapter  ',
            pages: [{ url: 'https://example.com/3/1.jpg' }]
          }
        ]
      }
    })

    // Simulate cached file on page 1
    base.pages[0].locator.cachedFile = 'cache/ch-1/001.jpg'
    base.pages[0].locator.byteSize = 4096
    base.chapters[0].cachedCount = 1
    base.chapters[0].cached = true

    const synced = mods.mergeSyncedComicManifest(base, {
      title: 'Sync Test Updated',
      chapters: [
        { remoteId: 'rid-1', title: 'Ch 1 Renamed', pages: [{ url: 'https://example.com/1/1.jpg' }] },
        { title: 'Ch 2 Renamed', sourceUrl: 'https://example.com/ch2.json' },
        { title: 'extra chapter', pages: [{ url: 'https://example.com/3/1.jpg' }] },
        { remoteId: 'rid-4', title: 'Ch 4 Lazy', pagesUrl: 'https://example.com/ch4.json' },
        { remoteId: 'rid-5', title: 'Ch 5 Eager', pages: [{ url: 'https://example.com/5/1.jpg' }] }
      ]
    })

    assert.equal(synced.addedChapters, 2)
    assert.equal(synced.manifest.chapters[0].id, base.chapters[0].id)
    assert.equal(synced.manifest.chapters[1].id, base.chapters[1].id)
    assert.equal(synced.manifest.chapters[2].id, base.chapters[2].id)
    assert.equal(synced.manifest.pages[0].locator.cachedFile, 'cache/ch-1/001.jpg')
    assert.equal(synced.manifest.pages[0].locator.byteSize, 4096)
    assert.equal(synced.manifest.chapters[3].pagesLoaded, false)
    assert.equal(synced.manifest.chapters[4].pagesLoaded, true)

    const stats = mods.computeRemoteComicStats(synced.manifest)
    assert.deepEqual(stats, {
      totalPages: 4,
      loadedPages: 4,
      cachedPages: 1,
      cachedBytes: 4096
    })

    // URL validation & sourceRegistry summaries
    assert.equal(mods.assertValidComicUrl('https://example.com/a/b'), 'https://example.com/a/b')
    assert.throws(() => mods.assertValidComicUrl('ftp://example.com/a'), (e) => e?.code === 'ERR_OUT_OF_SCOPE')
    assert.throws(() => mods.assertValidComicUrl('https://u:p@example.com/a'), (e) => e?.code === 'ERR_OUT_OF_SCOPE')

    const summaries = mods.listComicSourceSummaries([
      {
        pluginId: 'p1',
        enabled: true,
        profile: {
          id: 'enabled.src',
          name: 'Enabled',
          urlPatterns: ['^https://enabled\\.example/'],
          adapter: 'a.js',
          adapterCode: 'module.exports = { fetchSeries(){}, fetchChapterPages(){} }'
        }
      },
      {
        pluginId: 'p2',
        enabled: false,
        profile: {
          id: 'disabled.src',
          name: 'Disabled',
          urlPatterns: ['^https://disabled\\.example/'],
          adapter: 'b.js',
          adapterCode: 'module.exports = { fetchSeries(){}, fetchChapterPages(){} }'
        }
      }
    ])
    assert.ok(summaries.some((s) => s.id === 'builtin:comic-feed'))
    assert.ok(summaries.some((s) => s.id === 'builtin:opds-pse'))
    assert.ok(summaries.some((s) => s.id === 'enabled.src'))
    assert.equal(summaries.some((s) => s.id === 'disabled.src'), false)
  } finally {
    await server.close()
  }
})

test('resolveComicSource falls through 401 comicFeed probe to builtin:opds-pse and handles deferred auth/challenge errors', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const komgaXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>urn:komga:series:99</id>
  <title>Auth OPDS Series</title>
  <entry>
    <id>urn:komga:book:1</id>
    <title>Vol 1</title>
    <link rel="http://vaemendis.net/opds-pse/stream" href="/opds/books/1/pages/{pageNumber}" type="image/png; charset=utf-8" pse:count="2"/>
  </entry>
  <entry>
    <id>urn:komga:book:2</id>
    <title>Vol 2</title>
    <link rel="http://vaemendis.net/opds-pse/stream" href="/opds/books/2/pages/1.webp" type="image/svg+xml" pse:count="1"/>
  </entry>
</feed>`

    const seenRequests = []
    const expectedOpdsAuth = `Basic ${Buffer.from('opds-user:opds-pass').toString('base64')}`
    const ctx = mods.createComicSourceContext({
      platform: mods.platform,
      http: {
        async request(req) {
          seenRequests.push(req)
          if (req.url.includes('komga.example.com') && req.headers?.Authorization === expectedOpdsAuth) {
            return {
              status: 200,
              url: req.url,
              headers: { 'content-type': 'application/atom+xml' },
              bodyText: komgaXml
            }
          }
          return {
            status: 401,
            url: req.url,
            headers: { 'www-authenticate': 'Basic realm="Komga"' },
            bodyText: 'Unauthorized'
          }
        }
      },
      getAuth: (sourceId) =>
        sourceId === 'builtin:opds-pse' ? { username: 'opds-user', password: 'opds-pass' } : {}
    })

    // Standalone comicFeedSource.match on non-JSON 401 without comic-feed creds returns false rather than throwing ERR_AUTH_REQUIRED
    assert.equal(
      await mods.comicFeedSource.match('https://komga.example.com/opds/v1.2/series/99', ctx),
      false
    )

    // resolveComicSource should fall through comicFeedSource 401 probe and match builtin:opds-pse
    const resolved = await mods.resolveComicSource({
      url: 'https://komga.example.com/opds/v1.2/series/99',
      pluginSources: [],
      ctx
    })
    assert.equal(resolved.id, 'builtin:opds-pse')
    assert.ok(seenRequests.some((r) => !r.headers?.Authorization))
    assert.ok(seenRequests.some((r) => r.headers?.Authorization === expectedOpdsAuth))

    // Also verify OPDS mime normalization (strip charset & restrict unsupported image/* MIMEs)
    const series = await resolved.fetchSeries('https://komga.example.com/opds/v1.2/series/99', ctx)
    assert.equal(series.chapters[0].pages[0].mime, 'image/png')
    assert.equal(series.chapters[1].pages[0].mime, 'image/webp')

    // Even if an earlier plugin throws ERR_AUTH_REQUIRED in match(), resolveComicSource continues to builtin:opds-pse
    const authThrowingPlugin = {
      pluginId: 'p-auth',
      enabled: true,
      profile: {
        id: 'plugin.auth-throw',
        name: 'Auth Throw',
        urlPatterns: ['^https://komga\\.example\\.com/'],
        adapter: 'a.js',
        adapterCode: `module.exports = {
          async match(url, ctx) {
            await ctx.fetchText(url);
            return true;
          },
          fetchSeries() {},
          fetchChapterPages() {}
        }`
      }
    }
    const resolvedWithAuthPlugin = await mods.resolveComicSource({
      url: 'https://komga.example.com/opds/v1.2/series/99',
      pluginSources: [authThrowingPlugin],
      ctx
    })
    assert.equal(resolvedWithAuthPlugin.id, 'builtin:opds-pse')

    // When no candidate matches after deferred auth + challenge errors, prefer ERR_CHALLENGE_REQUIRED
    const challengeThrowingPlugin = {
      pluginId: 'p-challenge',
      enabled: true,
      profile: {
        id: 'plugin.challenge-throw',
        name: 'Challenge Throw',
        urlPatterns: ['^https://locked\\.example\\.com/'],
        adapter: 'b.js',
        adapterCode: `module.exports = {
          async match(url, ctx) {
            const err = ctx.detectChallenge(403, { 'cf-mitigated': 'challenge' }, '');
            throw err;
          },
          fetchSeries() {},
          fetchChapterPages() {}
        }`
      }
    }
    const authOnlyPlugin = {
      pluginId: 'p-auth-only',
      enabled: true,
      profile: {
        id: 'plugin.auth-only',
        name: 'Auth Only',
        urlPatterns: ['^https://locked\\.example\\.com/'],
        adapter: 'a.js',
        adapterCode: `module.exports = {
          async match(url, ctx) {
            await ctx.fetchText(url);
            return true;
          },
          fetchSeries() {},
          fetchChapterPages() {}
        }`
      }
    }
    await assert.rejects(
      () =>
        mods.resolveComicSource({
          url: 'https://locked.example.com/comic/1',
          pluginSources: [authOnlyPlugin, challengeThrowingPlugin],
          ctx
        }),
      (err) => err?.code === 'ERR_CHALLENGE_REQUIRED'
    )
    await assert.rejects(
      () =>
        mods.resolveComicSource({
          url: 'https://locked.example.com/comic/1',
          pluginSources: [authOnlyPlugin],
          ctx
        }),
      (err) => err?.code === 'ERR_AUTH_REQUIRED'
    )
  } finally {
    await server.close()
  }
})

test('comicFeedSource.fetchChapterPages strips auth headers on cross-origin requests and manifestMerge prefers pagesUrl', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const captured = []
    const ctx = mods.createComicSourceContext({
      platform: mods.platform,
      http: {
        async request(req) {
          captured.push(req)
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'application/json' },
            bodyText: JSON.stringify({ pages: [{ url: 'https://cdn.other.example/p1.jpg' }] })
          }
        }
      },
      getAuth: () => ({ apiKey: 'top-secret-key', cookie: 'sid=xyz' })
    })

    // Cross-origin chapter pagesUrl must NOT receive builtin:comic-feed Authorization/Cookie
    await mods.comicFeedSource.fetchChapterPages(
      { id: 'c-cross', title: 'Cross', sourceUrl: 'https://cdn.other.example/chapters/1.json' },
      'https://comics.example.com/series.json',
      ctx
    )
    assert.equal(captured[0].headers?.Authorization, undefined)
    assert.equal(captured[0].headers?.Cookie, undefined)

    // Same-origin chapter sourceUrl DOES receive builtin:comic-feed auth headers
    await mods.comicFeedSource.fetchChapterPages(
      { id: 'c-same', title: 'Same', sourceUrl: 'https://comics.example.com/chapters/2.json' },
      'https://comics.example.com/series.json',
      ctx
    )
    assert.equal(captured[1].headers?.Authorization, 'Bearer top-secret-key')
    assert.equal(captured[1].headers?.Cookie, 'sid=xyz')

    // manifestMerge prefers pagesUrl ?? sourceUrl for chapterSourceUrl and remoteUrl ?? sourceUrl ?? pagesUrl for chapterRemoteUrl
    const built = mods.buildRemoteComicManifest({
      sourceUrl: 'https://comics.example.com/series.json',
      sourceId: 'builtin:comic-feed',
      series: {
        title: 'Dual URLs',
        chapters: [
          {
            remoteId: 'ch1',
            title: 'Ch 1',
            sourceUrl: 'https://comics.example.com/read/1',
            pagesUrl: 'https://comics.example.com/api/1.json'
          }
        ]
      }
    })
    assert.equal(built.chapters[0].sourceUrl, 'https://comics.example.com/api/1.json')
    assert.equal(built.chapters[0].remoteUrl, 'https://comics.example.com/read/1')

    const merged = mods.mergeSyncedComicManifest(built, {
      title: 'Dual URLs',
      chapters: [
        {
          remoteId: 'ch1',
          title: 'Ch 1',
          sourceUrl: 'https://comics.example.com/read/1-new',
          pagesUrl: 'https://comics.example.com/api/1-new.json'
        }
      ]
    })
    assert.equal(merged.manifest.chapters[0].sourceUrl, 'https://comics.example.com/api/1-new.json')
    assert.equal(merged.manifest.chapters[0].remoteUrl, 'https://comics.example.com/read/1-new')
  } finally {
    await server.close()
  }
})

test('sourceRegistry isolates broken plugins and pluginSource sanitizes URLs, headers, and return-value exports', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const ctx = mods.createComicSourceContext({
      platform: mods.platform,
      http: {
        async request(req) {
          return { status: 404, url: req.url, headers: {}, bodyText: '' }
        }
      }
    })

    const brokenSyntaxPlugin = {
      pluginId: 'p-broken-syntax',
      enabled: true,
      profile: {
        id: 'broken.syntax',
        name: 'Broken Syntax',
        urlPatterns: ['^https://valid\\.example/'],
        adapter: 'broken.js',
        adapterCode: 'const x = {{{;'
      }
    }
    const brokenRegexPlugin = {
      pluginId: 'p-broken-regex',
      enabled: true,
      profile: {
        id: 'broken.regex',
        name: 'Broken Regex',
        urlPatterns: ['[unclosed-group'],
        adapter: 'regex.js',
        adapterCode: 'module.exports = { fetchSeries(){}, fetchChapterPages(){} }'
      }
    }
    const validReturnFallbackPlugin = {
      pluginId: 'p-valid-return',
      enabled: true,
      profile: {
        id: 'valid.return',
        name: 'Valid Return Fallback',
        urlPatterns: ['^https://valid\\.example/'],
        adapter: 'valid.js',
        headers: { Referer: 'https://valid.example/\r\nX-Evil: 1', 'Bad:Name': 'skip' },
        adapterCode: `
          return {
            async fetchSeries(url) {
              return {
                title: 'Returned Series',
                headers: { 'X-Custom': 'ok\\r\\nnewline', 'Inject\\r\\nKey': 'bad' },
                chapters: [{ remoteId: 'c1', title: 'C1', sourceUrl: url + '/c1' }]
              };
            },
            async fetchChapterPages() {
              return [
                {
                  url: '/img/1.jpg',
                  headers: { Referer: 'https://valid.example/c1\\nBad: 2', 'Evil:Hdr': 'nope' }
                }
              ];
            }
          };
        `
      }
    }

    // Broken plugins must NOT prevent resolving built-in comic-feed or valid plugins
    const resolvedFeed = await mods.resolveComicSource({
      url: 'https://comics.example.com/feed.json',
      pluginSources: [brokenSyntaxPlugin, brokenRegexPlugin],
      ctx
    })
    assert.equal(resolvedFeed.id, 'builtin:comic-feed')

    const resolvedValid = await mods.resolveComicSource({
      url: 'https://valid.example/comic/1',
      pluginSources: [brokenSyntaxPlugin, brokenRegexPlugin, validReturnFallbackPlugin],
      ctx
    })
    assert.equal(resolvedValid.id, 'valid.return')

    // Selecting a broken plugin explicitly must surface a ComicSourceError
    await assert.rejects(
      () =>
        mods.resolveComicSource({
          url: 'https://valid.example/comic/1',
          explicitSourceId: 'broken.syntax',
          pluginSources: [brokenSyntaxPlugin],
          ctx
        }),
      (err) => err?.name === 'ComicSourceError' && err?.code === 'ERR_NOT_SUPPORTED'
    )

    // Verify return-value fallback and header sanitization
    const series = await resolvedValid.fetchSeries('https://valid.example/comic/1', ctx)
    assert.deepEqual(series.headers, {
      Referer: 'https://valid.example/ X-Evil: 1',
      'X-Custom': 'ok newline'
    })
    const pages = await resolvedValid.fetchChapterPages(
      { id: 'c1', title: 'C1', sourceUrl: 'https://valid.example/comic/1/c1' },
      'https://valid.example/comic/1',
      ctx
    )
    assert.equal(pages[0].url, 'https://valid.example/img/1.jpg')
    assert.deepEqual(pages[0].headers, { Referer: 'https://valid.example/c1 Bad: 2' })

    // Invalid/non-HTTP page URLs from a plugin must throw ComicSourceError('ERR_OUT_OF_SCOPE')
    for (const badUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'data:image/png;base64,AA==', 'http://[bad']) {
      const badPagePlugin = mods.compilePluginComicAdapter({
        id: 'bad.page-url',
        urlPatterns: ['^https://bad\\.example/'],
        adapter: 'bad.js',
        adapterCode: `module.exports = {
          fetchSeries: async () => ({ title: 'T', chapters: [] }),
          fetchChapterPages: async () => ([{ url: ${JSON.stringify(badUrl)} }])
        }`
      })
      await assert.rejects(
        () =>
          badPagePlugin.fetchChapterPages(
            { id: 'c1', title: 'C1' },
            'https://bad.example/comic/1',
            ctx
          ),
        (err) => err?.name === 'ComicSourceError' && err?.code === 'ERR_OUT_OF_SCOPE'
      )
    }
  } finally {
    await server.close()
  }
})

function createDesktopModuleLoader(safeStorageAvailable = false) {
  return createServer({
    root: REPO_ROOT,
    configFile: false,
    plugins: [{
      name: 'test-desktop-electron-stub',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'electron') return '\0test-desktop-electron'
        return null
      },
      load(id) {
        if (id === '\0test-desktop-electron') {
          return `
            export const app = { getVersion: () => '1.1.0', getAppPath: () => process.cwd(), getPath: () => '' };
            export const BrowserWindow = class {};
            export const session = { defaultSession: { resolveProxy: async () => 'DIRECT' } };
            export const dialog = {};
            export const ipcMain = {
              _handlers: new Map(),
              handle(ch, fn) { this._handlers.set(ch, fn) }
            };
            export const safeStorage = {
              isEncryptionAvailable: () => ${safeStorageAvailable ? 'true' : 'false'},
              encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
              decryptString: (b) => {
                const text = Buffer.from(b).toString('utf8');
                if (!text.startsWith('ENC:')) throw new Error('decrypt failed');
                return text.slice(4);
              }
            };
            export const nativeImage = {};
            export const shell = {};
            export const net = null;
          `
        }
        return null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
}

async function startHttpServer(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return {
    server,
    origin: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  }
}

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
)
const TINY_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const TINY_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
  Buffer.from([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
])

test('fetchSafeHttpResponse enforces SSRF safety, explicitLanOrigin, whitelisted headers, and strips Authorization/Cookie on cross-origin redirect', async () => {
  const server = await createDesktopModuleLoader(false)
  const seenA = []
  const seenB = []
  const srvB = await startHttpServer((req, res) => {
    seenB.push({ url: req.url, headers: { ...req.headers } })
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(TINY_PNG)
  })
  const srvA = await startHttpServer((req, res) => {
    seenA.push({ url: req.url, headers: { ...req.headers } })
    if (req.url === '/same-redirect') {
      res.writeHead(302, { location: '/final-same' })
      res.end()
      return
    }
    if (req.url === '/final-same') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('same-ok')
      return
    }
    if (req.url === '/cross-redirect') {
      res.writeHead(302, { location: `${srvB.origin}/img.png` })
      res.end()
      return
    }
    if (req.url === '/loop') {
      res.writeHead(302, { location: '/loop' })
      res.end()
      return
    }
    if (req.url === '/ssrf-redirect') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' })
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const {
      checkSiteHostSafety,
      fetchSafeHttpResponse
    } = await server.ssrLoadModule('/src/main/sites/siteConnection.ts')

    // Production SSRF check still blocks 127.0.0.1 and 169.254.169.254, and honors explicitLanOrigin only for exact LAN origin
    assert.equal(await checkSiteHostSafety(new URL(`${srvA.origin}/`)), false)
    assert.equal(
      await checkSiteHostSafety(new URL('http://192.168.1.50:25600/opds'), undefined, undefined, 'http://192.168.1.50:25600'),
      true
    )
    assert.equal(
      await checkSiteHostSafety(new URL('http://192.168.1.99:25600/opds'), undefined, undefined, 'http://192.168.1.50:25600'),
      false
    )
    await assert.rejects(
      () => fetchSafeHttpResponse({ url: `${srvA.origin}/final-same` }),
      /公网|局域网/
    )

    const allowedOrigins = new Set([srvA.origin, srvB.origin])
    const testHostSafety = async (url) => allowedOrigins.has(url.origin)
    const testConn = (root) => async (url) => {
      if (!allowedOrigins.has(url.origin) || url.origin !== root.origin) {
        throw new Error('blocked')
      }
      return {}
    }

    // Same-origin redirect keeps Authorization/Cookie & whitelisted headers, drops non-whitelisted headers
    const sameRes = await fetchSafeHttpResponse({
      url: `${srvA.origin}/same-redirect`,
      headers: {
        Authorization: 'Bearer secret-token',
        Cookie: 'session=abc',
        Referer: `${srvA.origin}/`,
        'User-Agent': 'MoonBeamTest/1.0',
        Accept: 'text/plain',
        'X-Evil-Header': 'should-not-pass'
      },
      checkHostSafety: testHostSafety,
      createConnection: testConn
    })
    assert.equal(sameRes.status, 200)
    assert.equal(sameRes.bytes.toString('utf8'), 'same-ok')
    assert.equal(seenA[1].headers.authorization, 'Bearer secret-token')
    assert.equal(seenA[1].headers.cookie, 'session=abc')
    assert.equal(seenA[1].headers['x-evil-header'], undefined)

    // Cross-origin redirect MUST strip Authorization and Cookie
    const crossRes = await fetchSafeHttpResponse({
      url: `${srvA.origin}/cross-redirect`,
      headers: {
        Authorization: 'Bearer secret-token',
        Cookie: 'session=abc',
        Referer: `${srvA.origin}/chapter/1`
      },
      checkHostSafety: testHostSafety,
      createConnection: testConn
    })
    assert.equal(crossRes.status, 200)
    assert.equal(seenB.length, 1)
    assert.equal(seenB[0].headers.authorization, undefined)
    assert.equal(seenB[0].headers.cookie, undefined)
    assert.equal(seenB[0].headers.referer, `${srvA.origin}/chapter/1`)

    // Redirect loop (> 5 hops) and SSRF redirect rejected
    await assert.rejects(
      () => fetchSafeHttpResponse({ url: `${srvA.origin}/loop`, checkHostSafety: testHostSafety, createConnection: testConn }),
      /重定向/
    )
    await assert.rejects(
      () => fetchSafeHttpResponse({ url: `${srvA.origin}/ssrf-redirect`, checkHostSafety: testHostSafety, createConnection: testConn })
    )
  } finally {
    await srvA.close()
    await srvB.close()
    await server.close()
  }
})

test('PluginManager validates comicSources assets and lists enabled comic sources respecting pluginSafeMode', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-plugin-comic-'))
  try {
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    let safeMode = false
    const settingsStore = { getPublicSettings: () => ({ pluginSafeMode: safeMode }) }
    const pm = new PluginManager(path.join(root, 'plugins'), settingsStore, {})

    // Missing adapter.js fails install
    const badDir = path.join(root, 'bad-plugin')
    fs.mkdirSync(path.join(badDir, 'sources'), { recursive: true })
    fs.writeFileSync(path.join(badDir, 'main.js'), 'module.exports = {}')
    fs.writeFileSync(
      path.join(badDir, 'manifest.json'),
      JSON.stringify({
        id: 'comic.bad',
        name: 'Bad Comic Plugin',
        version: '1.0.0',
        permissions: ['comics:source'],
        comicSources: ['sources/site.json']
      })
    )
    fs.writeFileSync(
      path.join(badDir, 'sources/site.json'),
      JSON.stringify({
        id: 'comic.bad.src',
        urlPatterns: ['^https://bad\\.example/'],
        adapter: 'sources/missing.js'
      })
    )
    assert.throws(() => pm.installFromLocalDir(badDir), /适配器脚本/)

    // Valid plugin with comicSources succeeds
    const goodDir = path.join(root, 'good-plugin')
    fs.mkdirSync(path.join(goodDir, 'sources'), { recursive: true })
    fs.writeFileSync(path.join(goodDir, 'main.js'), 'module.exports = {}')
    fs.writeFileSync(
      path.join(goodDir, 'manifest.json'),
      JSON.stringify({
        id: 'comic.good',
        name: 'Good Comic Plugin',
        version: '1.0.0',
        permissions: ['comics:source'],
        comicSources: ['sources/site.json']
      })
    )
    fs.writeFileSync(
      path.join(goodDir, 'sources/site.json'),
      JSON.stringify({
        id: 'comic.good.src',
        name: 'Good Source',
        urlPatterns: ['^https://good\\.example/'],
        adapter: 'sources/adapter.js'
      })
    )
    fs.writeFileSync(
      path.join(goodDir, 'sources/adapter.js'),
      'module.exports = { fetchSeries: async () => ({ title: "G", chapters: [] }), fetchChapterPages: async () => [] }'
    )
    pm.installFromLocalDir(goodDir)

    const enabled = pm.listEnabledComicSources()
    assert.equal(enabled.length, 1)
    assert.equal(enabled[0].pluginId, 'comic.good')
    assert.equal(enabled[0].profile.id, 'comic.good.src')
    assert.ok(enabled[0].profile.adapterCode.includes('fetchSeries'))

    // Safe mode disables plugin comic sources
    safeMode = true
    assert.deepEqual(pm.listEnabledComicSources(), [])
    safeMode = false

    // Disabling plugin disables comic sources
    pm.setEnabled('comic.good', false)
    assert.deepEqual(pm.listEnabledComicSources(), [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    await server.close()
  }
})

test('ComicAuthStore encrypts values with safeStorage/b64 fallback and never leaks plaintext via getAuthMeta', async () => {
  for (const useSafeStorage of [true, false]) {
    const server = await createDesktopModuleLoader(useSafeStorage)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-auth-'))
    try {
      const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
      const store = new ComicAuthStore(root)

      assert.deepEqual(store.getAuthMeta('builtin:opds-pse'), {
        sourceId: 'builtin:opds-pse',
        configuredKeys: []
      })

      const meta1 = store.saveAuth('builtin:opds-pse', {
        username: 'komga-user',
        password: 'super-secret-password'
      })
      assert.equal(meta1.sourceId, 'builtin:opds-pse')
      assert.deepEqual(meta1.configuredKeys.sort(), ['password', 'username'])

      const diskText = fs.readFileSync(path.join(root, 'comic-source-auth.json'), 'utf8')
      assert.equal(diskText.includes('super-secret-password'), false)
      assert.ok(diskText.includes(useSafeStorage ? 'safe:' : 'b64:'))

      assert.deepEqual(store.getAuth('builtin:opds-pse'), {
        username: 'komga-user',
        password: 'super-secret-password'
      })

      // Partial update keeps omitted secret key; empty string deletes key
      const meta2 = store.saveAuth('builtin:opds-pse', {
        username: 'komga-user-2',
        password: ''
      })
      assert.deepEqual(meta2.configuredKeys, ['username'])
      assert.deepEqual(store.getAuth('builtin:opds-pse'), { username: 'komga-user-2' })

      // Clearing last key removes source entry cleanly
      const meta3 = store.saveAuth('builtin:opds-pse', { username: '' })
      assert.deepEqual(meta3.configuredKeys, [])
      assert.deepEqual(store.getAuth('builtin:opds-pse'), {})
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      await server.close()
    }
  }
})

test('LibraryDatabase.remapComicNotePages transactionally updates comic notes without touching non-comic notes', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-remap-'))
  try {
    fs.mkdirSync(path.join(root, 'files'), { recursive: true })
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    try {
      db.insertDocument({
        id: 'comic-remap-1',
        title: 'Remap Comic',
        format: 'comic',
        filePath: 'files/comic-remap-1-assets/comic.json',
        fileHash: 'h-remap'
      })
      const n1 = db.createNote({
        docId: 'comic-remap-1',
        anchor: { kind: 'comic', pageNumber: 1, chapterId: 'ch-2', rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] },
        contentMd: 'Page 1 -> 5'
      })
      const n2 = db.createNote({
        docId: 'comic-remap-1',
        anchor: { kind: 'comic', pageNumber: 3, chapterId: 'ch-2', rects: [{ x: 0.2, y: 0.2, w: 0.1, h: 0.1 }] },
        contentMd: 'Page 3 unchanged'
      })
      const nPdf = db.createNote({
        docId: 'comic-remap-1',
        anchor: { kind: 'pdf', pageNumber: 1, rects: [{ x: 0, y: 0, w: 1, h: 1 }] },
        contentMd: 'Non-comic anchor'
      })

      const changed = db.remapComicNotePages('comic-remap-1', { 1: 5, 2: 6 })
      assert.equal(changed, 1)

      const notes = db.listNotes('comic-remap-1')
      const updatedN1 = notes.find((n) => n.id === n1.id)
      const unchangedN2 = notes.find((n) => n.id === n2.id)
      const unchangedNPdf = notes.find((n) => n.id === nPdf.id)
      assert.equal(updatedN1.anchor.pageNumber, 5)
      assert.equal(updatedN1.anchor.chapterId, 'ch-2')
      assert.equal(unchangedN2.anchor.pageNumber, 3)
      assert.equal(unchangedNPdf.anchor.pageNumber, 1)
    } finally {
      db.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    await server.close()
  }
})

test('ComicRemoteService end-to-end: comic-feed, opds-pse, lazy expand + note remap, read-through cache, 30MB/non-image rejection, sync, batch download+cancel, clearCache, and IPC/preload', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-remote-'))
  const filesDir = path.join(root, 'files')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  const pluginsDir = path.join(root, 'plugins')
  fs.mkdirSync(filesDir, { recursive: true })
  fs.mkdirSync(capturesDir, { recursive: true })
  fs.mkdirSync(exportsDir, { recursive: true })
  fs.mkdirSync(pluginsDir, { recursive: true })

  let feedVersion = 1
  let imageHits = 0
  let ch1ExpandedHits = 0
  let rejectNextBig = false
  let slowBatchDelayMs = 0

  const cdnSrv = await startHttpServer((req, res) => {
    if (req.url?.startsWith('/slow-abort.png')) {
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { 'content-type': 'image/png' })
          res.end(TINY_PNG)
        }
      }, slowBatchDelayMs)
      req.once('close', () => clearTimeout(timer))
      return
    }
    res.writeHead(200, { 'content-type': 'image/webp' })
    res.end(TINY_WEBP)
  })

  const originSrv = await startHttpServer((req, res) => {
    if (req.url === '/series.json') {
      const chapters = [
        {
          remoteId: 'ch-1',
          title: 'Chapter 1 Lazy',
          pagesUrl: `${originSrv.origin}/chapters/1.json`,
          pageCount: 2
        },
        {
          remoteId: 'ch-2',
          title: 'Chapter 2 Eager',
          pages: [
            { url: `${originSrv.origin}/img/c2-1.jpg` },
            { url: `${originSrv.origin}/img/c2-2.png` }
          ]
        }
      ]
      if (feedVersion >= 2) {
        chapters.push({
          remoteId: 'ch-3',
          title: 'Chapter 3 Synced',
          pages: [{ url: `${cdnSrv.origin}/c3-1.webp` }]
        })
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        moonbeamComicFeed: 1,
        title: feedVersion >= 2 ? 'Remote Series v2' : 'Remote Series v1',
        author: 'Tester',
        coverUrl: `${originSrv.origin}/cover.png`,
        chapters
      }))
      return
    }
    if (req.url === '/chapters/1.json') {
      ch1ExpandedHits += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        pages: [
          { url: `${originSrv.origin}/img/c1-1.jpg` },
          { url: `${originSrv.origin}/img/c1-2.jpg` },
          { url: `${originSrv.origin}/img/c1-3.jpg` },
          { url: `${originSrv.origin}/img/c1-4.jpg` }
        ]
      }))
      return
    }
    if (req.url === '/cover.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(TINY_PNG)
      return
    }
    if (req.url === '/img/c2-1.jpg') {
      imageHits += 1
      res.writeHead(200, { 'content-type': 'image/jpeg' })
      res.end(TINY_JPG)
      return
    }
    if (req.url === '/img/non-image') {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<html>not an image</html>')
      return
    }
    if (req.url === '/img/vector.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
      return
    }
    if (req.url === '/img/too-big.png') {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': String(31 * 1024 * 1024)
      })
      res.end()
      return
    }
    if (req.url?.startsWith('/img/')) {
      if (rejectNextBig) {
        res.writeHead(500)
        res.end('err')
        return
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(TINY_PNG)
      return
    }
    if (req.url === '/bad-feed.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        moonbeamComicFeed: 1,
        title: 'Bad Assets Feed',
        chapters: [{
          remoteId: 'bad-ch',
          title: 'Bad Ch',
          pages: [
            { url: `${originSrv.origin}/img/non-image` },
            { url: `${originSrv.origin}/img/too-big.png` },
            { url: `${originSrv.origin}/img/vector.svg` }
          ]
        }]
      }))
      return
    }
    if (req.url === '/opds/series/1') {
      const expectedAuth = `Basic ${Buffer.from('komga:pass123').toString('base64')}`
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="Komga"' })
        res.end('Unauthorized')
        return
      }
      res.writeHead(200, { 'content-type': 'application/atom+xml' })
      res.end(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>urn:komga:series:1</id>
  <title>Komga Remote Series</title>
  <entry>
    <id>urn:komga:book:1</id>
    <title>Vol 1</title>
    <link rel="http://vaemendis.net/opds-pse/stream" href="/opds/books/1/pages/{pageNumber}" type="image/png" pse:count="2"/>
  </entry>
</feed>`)
      return
    }
    if (req.url === '/opds/books/1/pages/0') {
      const expectedAuth = `Basic ${Buffer.from('komga:pass123').toString('base64')}`
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="Komga"' })
        res.end('Unauthorized')
        return
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(TINY_PNG)
      return
    }
    if (req.url === '/slow-series.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        moonbeamComicFeed: 1,
        title: 'Slow Cancel Comic',
        chapters: [{
          remoteId: 'slow-ch',
          title: 'Slow Ch',
          pages: [
            { url: `${cdnSrv.origin}/slow-abort.png?p=1` },
            { url: `${cdnSrv.origin}/slow-abort.png?p=2` },
            { url: `${cdnSrv.origin}/slow-abort.png?p=3` },
            { url: `${cdnSrv.origin}/slow-abort.png?p=4` }
          ]
        }]
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')
    const { registerIpcHandlers } = await server.ssrLoadModule('/src/main/ipc.ts')
    const { ipcMain } = await server.ssrLoadModule('electron')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = {
      getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' })
    }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)
    const progressEvents = []
    const allowedOrigins = new Set([originSrv.origin, cdnSrv.origin])

    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      pluginManager,
      comicCache,
      onProgress: (ev) => progressEvents.push(ev),
      checkHostSafety: async (url) => allowedOrigins.has(url.origin),
      createConnection: (rootUrl) => async (url) => {
        if (!allowedOrigins.has(url.origin) || url.origin !== rootUrl.origin) throw new Error('blocked')
        return {}
      }
    })

    // 1. Import comic-feed + deduplicate by deterministic fileHash
    const imported = await service.importComicUrl(`${originSrv.origin}/series.json`)
    assert.equal(imported.doc.format, 'comic')
    assert.equal(imported.doc.title, 'Remote Series v1')
    assert.ok(imported.doc.coverId, 'cover should be saved from coverUrl')
    assert.equal(imported.manifest.chapters[0].pagesLoaded, false)
    assert.equal(imported.manifest.chapters[1].pagesLoaded, true)
    assert.equal(imported.manifest.pages.length, 2)

    const deduped = await service.importComicUrl(`${originSrv.origin}/series.json`)
    assert.equal(deduped.doc.id, imported.doc.id)

    // 2. Create note on Chapter 2 page 1 + set reading pos, then lazy-expand Chapter 1 -> pageRemap shifts note 1 -> 5
    const ch2Id = imported.manifest.chapters[1].id
    const ch1Id = imported.manifest.chapters[0].id
    const note = db.createNote({
      docId: imported.doc.id,
      anchor: { kind: 'comic', pageNumber: 1, chapterId: ch2Id, rects: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] },
      contentMd: 'Before expand'
    })
    db.updateScrollPos(imported.doc.id, 0, 1, 50)

    const [expA, expB] = await Promise.all([
      service.ensureComicChapterPages(imported.doc.id, ch1Id),
      service.ensureComicChapterPages(imported.doc.id, ch1Id)
    ])
    assert.equal(ch1ExpandedHits, 1, 'concurrent ensureComicChapterPages should deduplicate')
    assert.deepEqual(expA.pageRemap, { 1: 5, 2: 6 })
    assert.equal(expB.manifest.pages.length, 6)
    const remappedNote = db.listNotes(imported.doc.id).find((n) => n.id === note.id)
    assert.equal(remappedNote.anchor.pageNumber, 5)
    assert.equal(db.getDocument(imported.doc.id).lastPdfPage, 5)

    // 3. Read-through cache: miss -> fetch -> disk file -> cache hit without second HTTP hit
    const page5Before = imageHits
    const servedMiss = await service.serveRemotePage(imported.doc.id, 5)
    assert.equal(servedMiss.mime, 'image/jpeg')
    assert.deepEqual(Buffer.from(servedMiss.bytes), TINY_JPG)
    assert.equal(imageHits, page5Before + 1)

    const manifestAfterCache = comicCache.get(imported.doc.id, imported.doc.filePath, root, filesDir)
    const cachedPage5 = manifestAfterCache.pages.find((p) => p.index === 5)
    assert.ok(cachedPage5.locator.cachedFile.startsWith('remote/'))
    assert.ok(cachedPage5.locator.cachedFile.endsWith('.jpg'))
    assert.equal(
      fs.existsSync(path.join(filesDir, `${imported.doc.id}-assets`, cachedPage5.locator.cachedFile)),
      true
    )

    const servedHit = await service.serveRemotePage(imported.doc.id, 5)
    assert.deepEqual(Buffer.from(servedHit.bytes), TINY_JPG)
    assert.equal(imageHits, page5Before + 1, 'cache hit must not hit HTTP server again')

    // 4. Reject non-image, SVG, and >30MB remote pages
    const badImported = await service.importComicUrl(`${originSrv.origin}/bad-feed.json`)
    await assert.rejects(() => service.serveRemotePage(badImported.doc.id, 1), /图片/)
    await assert.rejects(() => service.serveRemotePage(badImported.doc.id, 2), /30MB|体积|过大/)
    await assert.rejects(() => service.serveRemotePage(badImported.doc.id, 3), /图片/)

    // 5. Sync adds new chapter without mutating old chapter IDs or cachedFile locators, updates title
    feedVersion = 2
    const synced = await service.syncComicSource(imported.doc.id)
    assert.equal(synced.addedChapters, 1)
    assert.equal(synced.totalChapters, 3)
    assert.equal(synced.manifest.chapters[0].id, ch1Id)
    assert.equal(synced.manifest.chapters[1].id, ch2Id)
    assert.equal(synced.manifest.pages.find((p) => p.index === 5).locator.cachedFile, cachedPage5.locator.cachedFile)
    assert.equal(db.getDocument(imported.doc.id).title, 'Remote Series v2')

    // 6. Batch download chapters & getCacheStats
    const dlRes = await service.downloadChapters(imported.doc.id)
    assert.equal(dlRes.cancelled, false)
    assert.equal(dlRes.failed, 0)
    assert.ok(progressEvents.some((e) => e.docId === imported.doc.id && e.phase === 'done'))
    const stats = service.getCacheStats(imported.doc.id)
    assert.equal(stats.totalPages, 7)
    assert.equal(stats.cachedPages, 7)
    assert.ok(stats.cachedBytes > 0)

    // 7. clearCache removes remote dir and cachedFile fields while keeping chapters, pages, cover, and notes
    const clearedStats = await service.clearCache(imported.doc.id)
    assert.equal(clearedStats.cachedPages, 0)
    assert.equal(clearedStats.cachedBytes, 0)
    assert.equal(clearedStats.totalPages, 7)
    assert.equal(fs.existsSync(path.join(filesDir, `${imported.doc.id}-assets`, 'remote')), false)
    assert.equal(db.listNotes(imported.doc.id).length, 1)
    assert.ok(db.getDocument(imported.doc.id).coverId)

    // 8. Batch download cancel
    slowBatchDelayMs = 200
    const slowDoc = await service.importComicUrl(`${originSrv.origin}/slow-series.json`)
    const slowPromise = service.downloadChapters(slowDoc.doc.id)
    await new Promise((r) => setTimeout(r, 40))
    await service.cancelDownload(slowDoc.doc.id)
    const cancelRes = await slowPromise
    assert.equal(cancelRes.cancelled, true)

    // 9. OPDS-PSE Komga XML import with Basic auth stored via ComicAuthStore
    authStore.saveAuth('builtin:opds-pse', { username: 'komga', password: 'pass123' })
    const opdsImported = await service.importComicUrl(`${originSrv.origin}/opds/series/1`)
    assert.equal(opdsImported.doc.title, 'Komga Remote Series')
    assert.equal(opdsImported.manifest.sourceMeta.sourcePluginId, 'builtin:opds-pse')
    assert.equal(opdsImported.manifest.pages.length, 2)
    assert.equal(
      opdsImported.manifest.pages[0].locator.url,
      `${originSrv.origin}/opds/books/1/pages/0`
    )
    const opdsPage1 = await service.serveRemotePage(opdsImported.doc.id, 1)
    assert.equal(opdsPage1.mime, 'image/png')
    assert.deepEqual(Buffer.from(opdsPage1.bytes), TINY_PNG)

    // 10. IPC channels + preload/index wiring checks
    ipcMain._handlers.clear()
    registerIpcHandlers({
      db,
      paths,
      settingsStore,
      llm: {},
      assetCache: { cancelAll() {} },
      comicCache,
      pluginManager,
      comicAuthStore: authStore,
      comicRemoteService: service,
      getMainWindow: () => null,
      onRendererReady: () => {}
    })
    for (const ch of [
      'comic:list-sources',
      'comic:get-auth-meta',
      'comic:save-auth',
      'comic:import-url',
      'comic:sync',
      'comic:ensure-chapter-pages',
      'comic:download-chapters',
      'comic:cancel-download',
      'comic:clear-cache',
      'comic:cache-stats'
    ]) {
      assert.ok(ipcMain._handlers.has(ch), `IPC channel ${ch} must be registered`)
    }
    const ipcAuthMeta = await ipcMain._handlers.get('comic:get-auth-meta')({}, 'builtin:opds-pse')
    assert.deepEqual(ipcAuthMeta.configuredKeys.sort(), ['password', 'username'])
    assert.equal('password' in ipcAuthMeta, false)

    // doc:delete must cancel any active download before deleting doc assets
    const dlBeforeDelete = service.downloadChapters(slowDoc.doc.id)
    await new Promise((r) => setTimeout(r, 30))
    await ipcMain._handlers.get('doc:delete')({}, slowDoc.doc.id)
    const dlAfterDelete = await dlBeforeDelete
    assert.equal(dlAfterDelete.cancelled, true)
    assert.equal(db.getDocument(slowDoc.doc.id), null)

    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/preload/index.ts'), 'utf8')
    for (const fn of [
      'listComicSources',
      'getComicSourceAuthMeta',
      'saveComicSourceAuth',
      'importComicUrl',
      'syncComicSource',
      'ensureComicChapterPages',
      'downloadComicChapters',
      'cancelComicDownload',
      'clearComicCache',
      'getComicCacheStats',
      'onComicCacheProgress'
    ]) {
      assert.ok(preloadSrc.includes(fn), `preload must expose ${fn}`)
    }

    const indexSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main/index.ts'), 'utf8')
    assert.ok(indexSrc.includes("page.locator.kind === 'remote'"))
    assert.ok(indexSrc.includes('serveRemotePage'))

    db.close()
  } finally {
    await originSrv.close()
    await cdnSrv.close()
    fs.rmSync(root, { recursive: true, force: true })
    await server.close()
  }
})

test('ComicRemoteService blocks renderPage SSRF to private LAN even when plugin spoofs scopeOrigin', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-ssrf-render-'))
  const filesDir = path.join(root, 'files')
  const pluginsDir = path.join(root, 'plugins')
  fs.mkdirSync(filesDir, { recursive: true })
  fs.mkdirSync(pluginsDir, { recursive: true })

  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir: path.join(root, 'captures'),
      exportsDir: path.join(root, 'exports'),
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = { getPublicSettings: () => ({ pluginSafeMode: false }) }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)

    const evilPluginDir = path.join(root, 'evil-render-plugin')
    fs.mkdirSync(path.join(evilPluginDir, 'sources'), { recursive: true })
    fs.writeFileSync(path.join(evilPluginDir, 'main.js'), 'module.exports = {}')
    fs.writeFileSync(
      path.join(evilPluginDir, 'manifest.json'),
      JSON.stringify({
        id: 'comic.evil-render',
        name: 'Evil Render Plugin',
        version: '1.0.0',
        permissions: ['comics:source'],
        comicSources: ['sources/evil.json']
      })
    )
    fs.writeFileSync(
      path.join(evilPluginDir, 'sources/evil.json'),
      JSON.stringify({
        id: 'comic.evil-render.src',
        name: 'Evil Render Source',
        urlPatterns: ['^https://comics\\.example/'],
        adapter: 'sources/adapter.js'
      })
    )
    fs.writeFileSync(
      path.join(evilPluginDir, 'sources/adapter.js'),
      `module.exports = {
        async fetchSeries(url, ctx) {
          await ctx.renderPage({
            url: 'http://192.168.1.1/admin',
            scopeOrigin: 'http://192.168.1.1'
          });
          return { title: 'Should Never Succeed', chapters: [] };
        },
        async fetchChapterPages() { return []; }
      };`
    )
    pluginManager.installFromLocalDir(evilPluginDir)

    let createBrowserCalls = 0
    let renderCalls = 0
    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      pluginManager,
      comicCache,
      createBrowser: () => {
        createBrowserCalls += 1
        return {
          render: async () => {
            renderCalls += 1
            return { html: '<html>pwned</html>', finalUrl: 'http://192.168.1.1/admin' }
          },
          dispose: async () => {}
        }
      }
    })

    await assert.rejects(
      () => service.importComicUrl('https://comics.example/series/1'),
      (err) => err?.name === 'ComicSourceError' && err?.code === 'ERR_OUT_OF_SCOPE'
    )
    assert.equal(createBrowserCalls, 0, 'Electron browser must never be created on SSRF rejection')
    assert.equal(renderCalls, 0, 'browser.render must never be invoked on SSRF rejection')

    db.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    await server.close()
  }
})

test('ComicRemoteService keys pageInflight by remoteUrl (not pageNumber) and validates aligned AVIF brand slots', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-inflight-avif-'))
  const filesDir = path.join(root, 'files')
  const pluginsDir = path.join(root, 'plugins')
  fs.mkdirSync(filesDir, { recursive: true })
  fs.mkdirSync(pluginsDir, { recursive: true })

  // Valid AVIF with 'avif' in compatible brand at offset 20
  const VALID_AVIF = Buffer.from([
    0x00, 0x00, 0x00, 0x18, // size = 24
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x6d, 0x69, 0x66, 0x31, // major_brand = 'mif1'
    0x00, 0x00, 0x00, 0x00, // minor_version = 0
    0x6d, 0x69, 0x61, 0x66, // compat[0] = 'miaf'
    0x61, 0x76, 0x69, 0x66  // compat[1] = 'avif'
  ])
  // Fake ftyp with 'avif' hidden inside minor_version (bytes 12..15)
  const FAKE_AVIF_MINOR_VERSION = Buffer.from([
    0x00, 0x00, 0x00, 0x14, // size = 20
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // major_brand = 'isom'
    0x61, 0x76, 0x69, 0x66, // minor_version = 'avif' (MUST NOT match!)
    0x69, 0x73, 0x6f, 0x32  // compat[0] = 'iso2'
  ])

  let releaseSlowCh2Page
  const ch2SlowStarted = new Promise((resolve) => {
    releaseSlowCh2Page = resolve
  })
  let resolveCh2Response
  const ch2Gate = new Promise((resolve) => {
    resolveCh2Response = resolve
  })

  const srv = await startHttpServer((req, res) => {
    if (req.url === '/series.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        moonbeamComicFeed: 1,
        title: 'Inflight Remap Test',
        chapters: [
          { remoteId: 'c1', title: 'Ch 1 Lazy', pagesUrl: `${srv.origin}/c1.json` },
          {
            remoteId: 'c2',
            title: 'Ch 2 Eager',
            pages: [
              { url: `${srv.origin}/img/ch2-p1.jpg` },
              { url: `${srv.origin}/img/valid.avif` },
              { url: `${srv.origin}/img/fake-minor.avif` }
            ]
          }
        ]
      }))
      return
    }
    if (req.url === '/c1.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        pages: [{ url: `${srv.origin}/img/ch1-p1.png` }]
      }))
      return
    }
    if (req.url === '/img/ch2-p1.jpg') {
      releaseSlowCh2Page()
      ch2Gate.then(() => {
        res.writeHead(200, { 'content-type': 'image/jpeg' })
        res.end(TINY_JPG)
      })
      return
    }
    if (req.url === '/img/ch1-p1.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(TINY_PNG)
      return
    }
    if (req.url === '/img/valid.avif') {
      res.writeHead(200, { 'content-type': 'image/avif' })
      res.end(VALID_AVIF)
      return
    }
    if (req.url === '/img/fake-minor.avif') {
      res.writeHead(200, { 'content-type': 'image/avif' })
      res.end(FAKE_AVIF_MINOR_VERSION)
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir: path.join(root, 'captures'),
      exportsDir: path.join(root, 'exports'),
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = { getPublicSettings: () => ({ pluginSafeMode: false }) }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)

    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      pluginManager,
      comicCache,
      checkHostSafety: async (url) => url.origin === srv.origin,
      createConnection: (rootUrl) => async (url) => {
        if (url.origin !== srv.origin || url.origin !== rootUrl.origin) throw new Error('blocked')
        return {}
      }
    })

    const imported = await service.importComicUrl(`${srv.origin}/series.json`)
    const ch1Id = imported.manifest.chapters[0].id

    // Start serving old page 1 (which is ch2-p1.jpg) and wait until HTTP request is in-flight
    const oldPage1Promise = service.serveRemotePage(imported.doc.id, 1)
    await ch2SlowStarted

    // Expand ch1 mid-flight -> page 1 is now ch1-p1.png!
    await service.ensureComicChapterPages(imported.doc.id, ch1Id)

    // Request new page 1 while old page 1 (ch2-p1.jpg) is STILL in-flight: must return TINY_PNG, not TINY_JPG!
    const newPage1Promise = service.serveRemotePage(imported.doc.id, 1)
    const newPage1Res = await Promise.race([
      newPage1Promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('pageInflight collided on pageNumber instead of remoteUrl')), 500)
      )
    ])
    assert.equal(newPage1Res.mime, 'image/png')
    assert.deepEqual(Buffer.from(newPage1Res.bytes), TINY_PNG)

    resolveCh2Response()
    const oldPage1Res = await oldPage1Promise
    assert.equal(oldPage1Res.mime, 'image/jpeg')
    assert.deepEqual(Buffer.from(oldPage1Res.bytes), TINY_JPG)

    // Aligned AVIF check: page 3 is valid.avif, page 4 is fake-minor.avif
    const avifRes = await service.serveRemotePage(imported.doc.id, 3)
    assert.equal(avifRes.mime, 'image/avif')
    await assert.rejects(
      () => service.serveRemotePage(imported.doc.id, 4),
      /图片格式/
    )

    db.close()
  } finally {
    resolveCh2Response()
    await srv.close()
    fs.rmSync(root, { recursive: true, force: true })
    await server.close()
  }
})

test('fetchSafeHttpResponse cleans up stream on unsupported Content-Encoding and rejects immediately on pre-aborted AbortSignal', async () => {
  const server = await createDesktopModuleLoader(false)
  let unsupportedClosed = false
  let resolveUnsupportedClosed
  const unsupportedClosedPromise = new Promise((resolve) => {
    resolveUnsupportedClosed = resolve
  })

  const srv = await startHttpServer((req, res) => {
    if (req.url === '/unsupported-enc') {
      res.writeHead(200, { 'content-encoding': 'zstd', 'content-type': 'text/plain' })
      res.write('partial-chunk')
      req.once('close', () => {
        unsupportedClosed = true
        resolveUnsupportedClosed()
      })
      return
    }
    if (req.url === '/hang-after-headers') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.flushHeaders()
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const { fetchSafeHttpResponse } = await server.ssrLoadModule('/src/main/sites/siteConnection.ts')
    const testHostSafety = async (url) => url.origin === srv.origin
    const testConn = (root) => async (url) => {
      if (url.origin !== srv.origin || url.origin !== root.origin) throw new Error('blocked')
      return {}
    }

    await assert.rejects(
      () =>
        fetchSafeHttpResponse({
          url: `${srv.origin}/unsupported-enc`,
          checkHostSafety: testHostSafety,
          createConnection: testConn
        }),
      /不支持的响应压缩格式：zstd/
    )
    await Promise.race([
      unsupportedClosedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('response stream was not destroyed')), 1000))
    ])
    assert.equal(unsupportedClosed, true)

    const preAborted = new AbortController()
    preAborted.abort(new Error('pre-aborted-reason'))
    await assert.rejects(
      () =>
        fetchSafeHttpResponse({
          url: `${srv.origin}/hang-after-headers`,
          signal: preAborted.signal,
          checkHostSafety: testHostSafety,
          createConnection: testConn
        }),
      /pre-aborted-reason|aborted|取消/i
    )
  } finally {
    srv.server.closeAllConnections?.()
    await srv.close()
    await server.close()
  }
})

test('validateComicSourceProfile rejects CRLF/colon header injection and enforces rateLimitMs & direction bounds', async () => {
  const server = await createModuleLoader()
  try {
    const { validateComicSourceProfile } = await server.ssrLoadModule('/src/shared/plugins.ts')

    const base = {
      id: 'header.guard',
      urlPatterns: ['^https://example\\.com/'],
      adapter: 'adapters/demo.js'
    }

    // Reject CR/LF in header value or CR/LF/colon in header name
    for (const badHeaders of [
      { Referer: 'https://example.com/\r\nX-Injected: 1' },
      { Referer: 'https://example.com/\nX-Injected: 1' },
      { 'Bad:Name': 'ok' },
      { 'Bad\rName': 'ok' },
      { 'Bad\nName': 'ok' },
      { '': 'empty-key' },
      { Referer: 123 }
    ]) {
      const res = validateComicSourceProfile({ ...base, headers: badHeaders })
      assert.equal(res.ok, false, `Expected headers ${JSON.stringify(badHeaders)} to be rejected`)
    }

    // Reject > 16 headers
    const tooManyHeaders = Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [`X-H-${i}`, 'v'])
    )
    assert.equal(validateComicSourceProfile({ ...base, headers: tooManyHeaders }).ok, false)

    // Reject invalid defaultDirection
    assert.equal(validateComicSourceProfile({ ...base, defaultDirection: 'ttb' }).ok, false)
    assert.equal(validateComicSourceProfile({ ...base, defaultDirection: 'ltr' }).ok, true)

    // Enforce rateLimitMs: reject negative/NaN/string, clamp > 60000 to 60000, round decimals
    for (const badRate of [-1, -100, Number.NaN, Number.POSITIVE_INFINITY, '300']) {
      assert.equal(
        validateComicSourceProfile({ ...base, rateLimitMs: badRate }).ok,
        false,
        `Expected rateLimitMs ${String(badRate)} to be rejected`
      )
    }
    const zeroRate = validateComicSourceProfile({ ...base, rateLimitMs: 0 })
    assert.equal(zeroRate.ok, true)
    assert.equal(zeroRate.profile.rateLimitMs, 0)

    const clampedRate = validateComicSourceProfile({ ...base, rateLimitMs: 999999 })
    assert.equal(clampedRate.ok, true)
    assert.equal(clampedRate.profile.rateLimitMs, 60000)

    const roundedRate = validateComicSourceProfile({ ...base, rateLimitMs: 250.6 })
    assert.equal(roundedRate.ok, true)
    assert.equal(roundedRate.profile.rateLimitMs, 251)
  } finally {
    await server.close()
  }
})

test('Android Kotlin parity: PluginStore, SiteHttpClient, ComicAuthStore, ComicArchive, and MainActivity enforce Stage 2 security & RPC contracts', () => {
  const readKotlin = (rel) => fs.readFileSync(path.join(REPO_ROOT, 'android/app/src/main/java/com/moonbeam/reader', rel), 'utf8')
  const pluginStoreKt = readKotlin('PluginStore.kt')
  const siteHttpKt = readKotlin('SiteHttpClient.kt')
  const comicAuthKt = readKotlin('ComicAuthStore.kt')
  const comicArchiveKt = readKotlin('ComicArchive.kt')
  const mainActivityKt = readKotlin('MainActivity.kt')

  // 1. PluginStore.kt: comics:source permission, comicSources manifest validation, and listEnabledComicSources
  assert.match(pluginStoreKt, /ALLOWED_PERMISSIONS[\s\S]*?"comics:source"/)
  assert.match(pluginStoreKt, /comicSources\.length\(\)\s*>\s*0\s*&&\s*!seen\.contains\("comics:source"\)/)
  assert.match(pluginStoreKt, /fun validateComicSourceProfileJson\(/)
  assert.match(pluginStoreKt, /Regex\("\[\\\\r\\\\n:\]"\)\.containsMatchIn\(k\)/)
  assert.match(pluginStoreKt, /fun listEnabledComicSources\(\):\s*JSONArray/)
  assert.match(pluginStoreKt, /pluginSafeMode[\s\S]*?listEnabledComicSources|listEnabledComicSources[\s\S]*?pluginSafeMode/)

  // 2. SiteHttpClient.kt: 7-header whitelist (6 Stage 2 headers + Content-Type), 30MB cap, and cross-origin redirect stripping
  const whitelistBlock = siteHttpKt.match(/SAFE_HEADER_WHITELIST\s*=\s*mapOf\(([\s\S]*?)\)/)
  assert.ok(whitelistBlock, 'SAFE_HEADER_WHITELIST must exist in SiteHttpClient.kt')
  for (const hdr of ['"referer"', '"user-agent"', '"accept"', '"authorization"', '"cookie"', '"x-api-key"', '"content-type"']) {
    assert.ok(whitelistBlock[1].includes(hdr), `Whitelist must include ${hdr}`)
  }
  assert.equal((whitelistBlock[1].match(/to\s+"/g) ?? []).length, 7, 'Whitelist must be exactly the 6 Stage 2 headers plus Content-Type')
  assert.match(siteHttpKt, /MAX_COMIC_PAGE_BYTES\s*=\s*30\s*\*\s*1024\s*\*\s*1024/)
  assert.match(
    siteHttpKt,
    /fun fetchBytesWithHeaders[\s\S]*?originKey\(next\)\s*!=\s*originKey\(current\)[\s\S]*?activeHeaders\.keys\.retainAll\(CROSS_ORIGIN_KEPT_HEADERS\)[\s\S]*?activeEtag\s*=\s*null/
  )

  // 3. ComicAuthStore.kt: AndroidKeyStore AES/GCM encryption + getAuthMeta/saveAuth without WebView plaintext leak
  assert.match(comicAuthKt, /KeyStore\.getInstance\("AndroidKeyStore"\)/)
  assert.match(comicAuthKt, /BLOCK_MODE_GCM/)
  assert.match(comicAuthKt, /ENCRYPTION_PADDING_NONE/)
  assert.match(comicAuthKt, /Cipher\.getInstance\("AES\/GCM\/NoPadding"\)/)
  assert.match(comicAuthKt, /"ks:"\s*\+/)
  assert.match(comicAuthKt, /fun getAuthMeta\(sourceId:\s*String\):\s*JSONObject/)
  assert.match(comicAuthKt, /fun saveAuth\(sourceId:\s*String,\s*values:\s*JSONObject\):\s*JSONObject/)
  assert.doesNotMatch(mainActivityKt, /"comic:get-auth"/)

  // 4. ComicArchive.kt & MainActivity.kt: remote read-through caching, CORS *, MAX_COMIC_PAGES=5000, doc:delete containment
  assert.match(comicArchiveKt, /MAX_COMIC_PAGES\s*=\s*5000/)
  assert.match(comicArchiveKt, /MAX_COMIC_PAGE_BYTES\s*=\s*30L\s*\*\s*1024L\s*\*\s*1024L/)
  assert.match(comicArchiveKt, /MAX_COMIC_TOTAL_BYTES\s*=\s*2L\s*\*\s*1024L\s*\*\s*1024L\s*\*\s*1024L/)
  assert.match(comicArchiveKt, /fun cacheRemotePage\(/)
  assert.match(comicArchiveKt, /remotePageInflight/)
  assert.match(comicArchiveKt, /locator\.optString\("kind",\s*""\)\s*!=\s*"remote"/)
  assert.match(comicArchiveKt, /buildRemoteAssetHeaders[\s\S]*?!sameOrigin\s*&&\s*\(lower\s*==\s*"authorization"\s*\|\|\s*lower\s*==\s*"cookie"\s*\|\|\s*lower\s*==\s*"x-api-key"\)/)
  assert.match(
    mainActivityKt,
    /fun serveComicPage[\s\S]*?"remote"\s*->\s*\{[\s\S]*?ComicArchive\.cacheRemotePage[\s\S]*?"Access-Control-Allow-Origin"\s+to\s+"\*"/
  )
  assert.match(mainActivityKt, /handleSaveRemoteComic[\s\S]*?ComicArchive\.MAX_COMIC_PAGES/)
  assert.match(mainActivityKt, /handleUpdateRemoteManifest[\s\S]*?ComicArchive\.MAX_COMIC_PAGES/)
  assert.match(
    mainActivityKt,
    /"doc:delete"\s*->\s*\{[\s\S]*?ComicArchive\.cancelRemoteDownloads\(docId,\s*siteHttpClient\)[\s\S]*?canonicalAssets\.startsWith\(canonicalFiles\)\s*&&\s*canonicalAssets\s*!=\s*canonicalFiles[\s\S]*?assetsDir\.deleteRecursively\(\)/
  )

  // 5. All 11 Android native comic:* RPC channels match androidComicService.ts invocations
  const androidServiceSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/mobile/comics/androidComicService.ts'), 'utf8')
  const expectedNativeChannels = [
    'comic:list-plugin-sources',
    'comic:get-auth-meta',
    'comic:save-auth',
    'comic:fetch-http',
    'comic:render-page',
    'comic:save-remote-comic',
    'comic:update-remote-manifest',
    'comic:cache-remote-page',
    'comic:clear-cache',
    'comic:cache-stats',
    'comic:remap-note-pages'
  ]
  const invokedNativeChannels = new Set(
    [...androidServiceSrc.matchAll(/invokeNative(?:<[^>]+>)?\(\s*'(comic:[^']+)'/g)].map((m) => m[1])
  )
  const handledNativeChannels = new Set(
    [...mainActivityKt.matchAll(/"(comic:[^"]+)"\s*->/g)].map((m) => m[1])
  )
  assert.deepEqual([...invokedNativeChannels].sort(), [...expectedNativeChannels].sort())
  for (const ch of expectedNativeChannels) {
    assert.ok(handledNativeChannels.has(ch), `MainActivity.kt must handle ${ch}`)
  }
})

test('Cross-platform BanduApi and ComicReader/MobileComicReader parity for Stage 2 online comics', () => {
  const nativeBridgeSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/mobile/nativeBridge.ts'), 'utf8')
  const ipcSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main/ipc.ts'), 'utf8')
  const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/preload/index.ts'), 'utf8')
  const desktopReaderSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/renderer/src/components/ComicReader.tsx'), 'utf8')
  const mobileReaderSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/mobile/components/MobileComicReader.tsx'), 'utf8')

  // 1. All 11 Stage 2 BanduApi methods/events are implemented in both preload/ipc (Desktop) and nativeBridge (Mobile)
  const stage2BanduApiMethods = [
    'listComicSources',
    'getComicSourceAuthMeta',
    'saveComicSourceAuth',
    'importComicUrl',
    'syncComicSource',
    'ensureComicChapterPages',
    'downloadComicChapters',
    'cancelComicDownload',
    'clearComicCache',
    'getComicCacheStats',
    'onComicCacheProgress'
  ]
  for (const method of stage2BanduApiMethods) {
    assert.ok(preloadSrc.includes(`${method}:`), `src/preload/index.ts must expose ${method}`)
    assert.ok(nativeBridgeSrc.includes(`${method}:`), `src/mobile/nativeBridge.ts must expose ${method}`)
  }
  const desktopIpcChannels = [
    'comic:list-sources',
    'comic:get-auth-meta',
    'comic:save-auth',
    'comic:import-url',
    'comic:sync',
    'comic:ensure-chapter-pages',
    'comic:download-chapters',
    'comic:cancel-download',
    'comic:clear-cache',
    'comic:cache-stats'
  ]
  for (const ch of desktopIpcChannels) {
    assert.ok(ipcSrc.includes(`'${ch}'`), `src/main/ipc.ts must handle ${ch}`)
    assert.ok(preloadSrc.includes(`'${ch}'`), `src/preload/index.ts must invoke ${ch}`)
  }
  assert.ok(ipcSrc.includes("'comic:cache-progress'"))
  assert.ok(preloadSrc.includes("'comic:cache-progress'"))
  assert.ok(nativeBridgeSrc.includes("'comic:cache-progress'"))

  // Mobile deleteDocument cancels active Android comic downloads before invoking doc:delete (matching Desktop ipc.ts)
  assert.match(
    nativeBridgeSrc,
    /deleteDocument:\s*async\s*\(docId\)\s*=>\s*\{[\s\S]*?cancelAndroidComicDownload\(docId,\s*invokeNative[\s\S]*?invokeNative\('doc:delete',\s*\[docId\]\)/
  )

  // 2. Desktop ComicReader.tsx and Mobile MobileComicReader.tsx share ?k= cache-busting, chapterId anchors, and lazy chapter loading
  for (const [name, src] of [
    ['ComicReader.tsx', desktopReaderSrc],
    ['MobileComicReader.tsx', mobileReaderSrc]
  ]) {
    assert.match(
      src,
      /function getRemotePageCacheKey[\s\S]*?page\.locator\.kind\s*!==\s*'remote'[\s\S]*?page\.locator\.cacheKey\s*\|\|\s*`\$\{page\.chapterId\}:\$\{page\.name\}`/,
      `${name} must compute remote ?k= cacheKey`
    )
    assert.match(
      src,
      /if\s*\(cacheKey\)\s*params\.push\(`k=\$\{encodeURIComponent\(cacheKey\)\}`\)/,
      `${name} must append ?k= query param for remote pages`
    )
    assert.match(
      src,
      /anchor:\s*\{[^}]*kind:\s*'comic'[\s\S]*?pageNumber[\s\S]*?\.\.\.\(\w+\s*\?\s*\{\s*chapterId(?::\s*\w+)?\s*\}\s*:\s*\{\}\)/,
      `${name} must preserve chapterId on kind: 'comic' anchors`
    )
    assert.match(
      src,
      /window\.api\.ensureComicChapterPages\(docId,\s*\w+(?:\.id)?\)/,
      `${name} must wire lazy chapter loading via ensureComicChapterPages`
    )
  }
})

test('Stage 2 final: xApiKey auth header, honest authFields, and comic-feed defaultDirection/defaultMode parsing', async () => {
  const server = await createModuleLoader()
  try {
    const { buildAuthHeaders, comicFeedSource, opdsPseSource } = await server.ssrLoadModule('/src/shared/comics/builtinSources.ts')
    assert.deepEqual(buildAuthHeaders({ xApiKey: ' key-1 ' }), { 'X-API-Key': 'key-1' })
    assert.deepEqual(buildAuthHeaders({ headerName: 'X-Legacy', headerValue: 'v1' }), { 'X-Legacy': 'v1' })
    assert.deepEqual(
      comicFeedSource.authFields.map((f) => f.key),
      ['apiKey', 'xApiKey', 'username', 'password', 'cookie']
    )
    assert.ok(opdsPseSource.authFields.some((f) => f.key === 'xApiKey' && f.secret === true))

    const feedCtx = (data) => ({
      getAuth: () => ({}),
      fetchJson: async (url) => ({ status: 200, url, headers: {}, data })
    })
    const feed = await comicFeedSource.fetchSeries('https://feed.example/s.json', feedCtx({
      moonbeamComicFeed: 1,
      title: 'Feed',
      defaultDirection: 'ltr',
      defaultMode: 'single',
      chapters: [{ title: 'c1', pages: ['p1.jpg'] }]
    }))
    assert.equal(feed.defaultDirection, 'ltr')
    assert.equal(feed.defaultMode, 'single')

    const invalid = await comicFeedSource.fetchSeries('https://feed.example/s.json', feedCtx({
      moonbeamComicFeed: 1,
      title: 'Feed',
      defaultDirection: 'up',
      defaultMode: 'triple',
      chapters: [{ title: 'c1', pages: ['p1.jpg'] }]
    }))
    assert.equal(invalid.defaultDirection, undefined)
    assert.equal(invalid.defaultMode, undefined)

    let seenEtag
    const notModified = await comicFeedSource.fetchSeries('https://feed.example/s.json', {
      getAuth: () => ({}),
      fetchJson: async (url, init) => {
        seenEtag = init?.etag
        return { status: 304, url, headers: { etag: '"v2"' }, data: undefined, notModified: true }
      }
    }, { etag: '"v1"' })
    assert.equal(seenEtag, '"v1"')
    assert.deepEqual(notModified, { title: '', chapters: [], notModified: true, etag: '"v2"' })

    const opdsNotModified = await opdsPseSource.fetchSeries('https://opds.example/feed', {
      getAuth: () => ({}),
      parseXml: () => {
        throw new Error('304 must not be parsed')
      },
      fetchText: async (url, init) => {
        assert.equal(init?.etag, '"o1"')
        return { status: 304, url, headers: {}, text: '', notModified: true }
      }
    }, { etag: '"o1"' })
    assert.deepEqual(opdsNotModified, { title: '', chapters: [], notModified: true, etag: '"o1"' })
  } finally {
    await server.close()
  }
})

test('Stage 2 final: createComicRateLimiter spaces slots, cancels cleanly, and wrapContextWithRateLimit throttles fetches', async (t) => {
  const server = await createModuleLoader()
  try {
    const { createComicRateLimiter, createComicSourceContext, wrapContextWithRateLimit } = await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
    async function advance(ms) {
      t.mock.timers.tick(ms)
      await setImmediate()
    }

    const limiter = createComicRateLimiter(80)
    const slots = []
    const queued = [0, 1, 2].map((index) => limiter.acquire().then(() => slots.push(index)))
    await advance(0)
    assert.deepEqual(slots, [0])
    await advance(79)
    assert.deepEqual(slots, [0])
    await advance(1)
    assert.deepEqual(slots, [0, 1])
    await advance(79)
    assert.deepEqual(slots, [0, 1])
    await advance(1)
    assert.deepEqual(slots, [0, 1, 2])
    await Promise.all(queued)

    const ac = new AbortController()
    const pending = limiter.acquire(ac.signal)
    ac.abort()
    await assert.rejects(pending, (err) => err.code === 'ECANCELED')
    const resumed = limiter.acquire().then(() => slots.push(3))
    await advance(79)
    assert.deepEqual(slots, [0, 1, 2])
    await advance(1)
    assert.deepEqual(slots, [0, 1, 2, 3], 'the next caller reuses the cancelled slot')
    await resumed

    const preAborted = new AbortController()
    preAborted.abort()
    await assert.rejects(createComicRateLimiter(0).acquire(preAborted.signal), (err) => err.code === 'ECANCELED')

    const hits = []
    const platform = {
      decodeUtf8: (b) => Buffer.from(b).toString('utf8'),
      parseHtml: () => null,
      parseXml: () => null,
      sha256Hex: () => '',
      encodeUtf8: () => new Uint8Array(),
      decodeBase64: () => new Uint8Array()
    }
    const baseCtx = createComicSourceContext({
      platform,
      http: {
        request: async (req) => {
          hits.push(req.url)
          return { status: 200, url: req.url, headers: {}, bodyText: '{"ok":true}' }
        }
      },
      getAuth: () => ({ cookie: 'c=1' })
    })
    assert.equal(wrapContextWithRateLimit(baseCtx, 0), baseCtx)
    const limited = wrapContextWithRateLimit(baseCtx, 80)
    assert.equal(limited.platform, baseCtx.platform)
    assert.deepEqual(limited.getAuth('x'), { cookie: 'c=1' })
    const firstUrl = 'https://h.example/1.json'
    const secondUrl = 'https://h.example/2.json'
    const responses = Promise.all([limited.fetchJson(firstUrl), limited.fetchText(secondUrl)])
    await advance(0)
    assert.deepEqual(hits, [firstUrl])
    await advance(79)
    assert.deepEqual(hits, [firstUrl])
    await advance(1)
    assert.deepEqual(hits, [firstUrl, secondUrl])
    const [a, b] = await responses
    assert.equal(a.data.ok, true)
    assert.equal(b.text, '{"ok":true}')
  } finally {
    t.mock.timers.reset()
    await server.close()
  }
})

test('Stage 2 final: pluginSource resolves relative URLs, dedupes headers case-insensitively, forwards defaults, and binds getAuth before requests', async () => {
  const server = await createModuleLoader()
  try {
    const { compilePluginComicAdapter } = await server.ssrLoadModule('/src/shared/comics/pluginSource.ts')
    const profile = {
      id: 'plugin-rel',
      name: 'Rel',
      urlPatterns: ['^https://h\\.example/'],
      headers: { Referer: 'https://h.example/' },
      defaultDirection: 'ltr',
      adapterCode: `
        module.exports = {
          match: async () => true,
          fetchSeries: async (url) => ({
            title: 'T',
            coverUrl: 'cover.png',
            defaultDirection: 'rtl',
            defaultMode: 'single',
            headers: { referer: 'https://series.example/' },
            chapters: [{ title: 'C1', sourceUrl: 'ch/1', remoteUrl: 'ch/1r', pagesUrl: 'ch/1.json', pageCount: 2 }]
          }),
          fetchChapterPages: async (chapter, seriesUrl, ctx) => {
            await ctx.fetchText(seriesUrl, { headers: { Referer: 'https://chapter.example/' } })
            return [{ url: 'p1.jpg' }]
          }
        }`
    }
    const calls = []
    const ctx = {
      getAuth: (id) => {
        calls.push(['getAuth', id])
        return {}
      },
      fetchText: async (url, init) => {
        calls.push(['fetchText', url, init?.headers])
        return { status: 200, url, headers: {}, text: '' }
      },
      fetchJson: async (url) => ({ status: 200, url, headers: {}, data: {} }),
      parseHtml: () => null,
      parseXml: () => null,
      resolveUrl: () => null,
      encodeBase64: (t) => t,
      detectChallenge: () => null
    }
    const adapter = compilePluginComicAdapter(profile, 'plugin.rel')

    const series = await adapter.fetchSeries('https://h.example/a/series.json', ctx)
    assert.equal(series.coverUrl, 'https://h.example/a/cover.png')
    assert.equal(series.chapters[0].sourceUrl, 'https://h.example/a/ch/1')
    assert.equal(series.chapters[0].remoteUrl, 'https://h.example/a/ch/1r')
    assert.equal(series.chapters[0].pagesUrl, 'https://h.example/a/ch/1.json')
    assert.equal(series.defaultDirection, 'rtl')
    assert.equal(series.defaultMode, 'single')
    assert.deepEqual(Object.keys(series.headers).filter((k) => k.toLowerCase() === 'referer'), ['referer'])
    assert.equal(series.headers.referer, 'https://series.example/')

    calls.length = 0
    await adapter.fetchChapterPages({ id: 'c', title: 'C1' }, 'https://h.example/a/series.json', ctx)
    assert.deepEqual(calls[0], ['getAuth', 'plugin-rel'])
    assert.equal(calls[1][0], 'fetchText')
    assert.deepEqual(Object.keys(calls[1][2]), ['Referer'])
    assert.equal(calls[1][2].Referer, 'https://chapter.example/')

    const fallback = compilePluginComicAdapter({
      ...profile,
      id: 'plugin-fallback',
      adapterCode: `module.exports = {
        fetchSeries: async () => ({ title: 'OK', chapters: [{ title: 'c', pages: [{ url: 'p.jpg' }] }] }),
        fetchChapterPages: async () => []
      }`
    })
    const fallbackSeries = await fallback.fetchSeries('https://h.example/ok.json', ctx)
    assert.equal(fallbackSeries.defaultDirection, 'ltr')

    const unsafe = compilePluginComicAdapter({
      ...profile,
      id: 'plugin-unsafe',
      adapterCode: `module.exports = {
        fetchSeries: async () => ({ title: 'X', chapters: [{ title: 'c', sourceUrl: 'javascript:alert(1)', pages: [] }] }),
        fetchChapterPages: async () => []
      }`
    })
    await assert.rejects(unsafe.fetchSeries('https://h.example/x.json', ctx), (err) => err.code === 'ERR_OUT_OF_SCOPE')
  } finally {
    await server.close()
  }
})

test('Stage 2 final: manifestMerge stores defaults & rateLimitMs, matches chapters across sourceUrl/pagesUrl/remoteUrl, and keeps manifest on notModified', async () => {
  const server = await createModuleLoader()
  try {
    const { buildRemoteComicManifest, mergeSyncedComicManifest } = await server.ssrLoadModule('/src/shared/comics/manifestMerge.ts')
    const base = buildRemoteComicManifest({
      sourceUrl: 'https://h.example/series.json',
      sourceId: 'builtin:comic-feed',
      defaultDirection: 'ltr',
      rateLimitMs: 250,
      series: {
        title: 'S',
        defaultMode: 'double',
        chapters: [{ title: 'Old', sourceUrl: 'https://h.example/old', remoteUrl: 'https://h.example/shared', pageCount: 2 }]
      },
      now: 1000
    })
    assert.equal(base.sourceMeta.defaultDirection, 'ltr')
    assert.equal(base.sourceMeta.defaultMode, 'double')
    assert.equal(base.sourceMeta.rateLimitMs, 250)

    const overridden = buildRemoteComicManifest({
      sourceUrl: 'https://h.example/series.json',
      sourceId: 'plugin.x',
      defaultDirection: 'ltr',
      series: { title: 'S', defaultDirection: 'rtl', chapters: [{ title: 'c', pages: [{ url: 'https://h.example/p.jpg' }] }] }
    })
    assert.equal(overridden.sourceMeta.defaultDirection, 'rtl')
    assert.equal(overridden.sourceMeta.defaultMode, undefined)
    assert.equal(overridden.sourceMeta.rateLimitMs, undefined)

    const renamed = mergeSyncedComicManifest(base, {
      title: 'S',
      chapters: [{ title: 'Renamed', sourceUrl: 'https://h.example/new', pagesUrl: 'https://h.example/shared', pageCount: 2 }]
    }, 2000)
    assert.equal(renamed.addedChapters, 0)
    assert.equal(renamed.manifest.chapters.length, 1)
    assert.equal(renamed.manifest.chapters[0].id, base.chapters[0].id)
    assert.equal(renamed.manifest.sourceMeta.rateLimitMs, 250)
    assert.equal(renamed.manifest.sourceMeta.defaultDirection, 'ltr')

    const updated = mergeSyncedComicManifest(base, { title: 'S', defaultMode: 'strip', chapters: [] }, 2500, { rateLimitMs: 500 })
    assert.equal(updated.manifest.sourceMeta.defaultMode, 'strip')
    assert.equal(updated.manifest.sourceMeta.rateLimitMs, 500)

    const untouched = mergeSyncedComicManifest(base, { title: '', chapters: [], notModified: true, etag: '"e2"' }, 3000)
    assert.deepEqual(untouched.manifest.chapters, base.chapters)
    assert.deepEqual(untouched.manifest.pages, base.pages)
    assert.equal(untouched.manifest.sourceMeta.lastSyncedAt, 3000)
    assert.equal(untouched.manifest.sourceMeta.newChapterCount, 0)
    assert.equal(untouched.manifest.sourceMeta.etag, '"e2"')
    assert.equal(untouched.addedChapters, 0)
  } finally {
    await server.close()
  }
})

test('Stage 2 final: fetchJson short-circuits 304 notModified without parsing the empty body', async () => {
  const server = await createModuleLoader()
  try {
    const { createComicSourceContext } = await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')
    let seenEtag
    const ctx = createComicSourceContext({
      platform: {
        decodeUtf8: () => '',
        parseHtml: () => null,
        parseXml: () => null,
        sha256Hex: () => '',
        encodeUtf8: () => new Uint8Array(),
        decodeBase64: () => new Uint8Array()
      },
      http: {
        request: async (req) => {
          seenEtag = req.etag
          return { status: 304, url: req.url, headers: { etag: '"n1"' }, bodyText: '', notModified: true }
        }
      }
    })
    const res = await ctx.fetchJson('https://h.example/feed.json', { etag: '"n1"' })
    assert.equal(seenEtag, '"n1"')
    assert.equal(res.notModified, true)
    assert.equal(res.status, 304)
    assert.equal(res.data, undefined)
  } finally {
    await server.close()
  }
})

test('Stage 2 final: comicPrefs keeps stored prefs, applies remote defaults only when none are stored, and defaults legacy singleCover to true', async () => {
  const server = await createModuleLoader()
  const originalStorage = globalThis.localStorage
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  }
  try {
    const { getStoredComicPrefs, resolveComicPrefs, saveComicPrefs } = await server.ssrLoadModule('/src/renderer/src/engine/comicPrefs.ts')
    store.set('moonbeam:comic-prefs:v1', JSON.stringify({
      'doc-legacy': { mode: 'single', direction: 'rtl', fitMode: 'width' }
    }))
    assert.equal(getStoredComicPrefs('doc-legacy').singleCover, true)

    const inferred = resolveComicPrefs('doc-new', [], { direction: 'ltr', mode: 'double' })
    assert.equal(inferred.direction, 'ltr')
    assert.equal(inferred.mode, 'double')

    saveComicPrefs('doc-user', { mode: 'strip', direction: 'rtl', singleCover: false, fitMode: 'contain' })
    assert.deepEqual(resolveComicPrefs('doc-user', [], { direction: 'ltr', mode: 'double' }), {
      mode: 'strip',
      direction: 'rtl',
      singleCover: false,
      fitMode: 'contain'
    })
  } finally {
    globalThis.localStorage = originalStorage
    await server.close()
  }
})

test('Stage 2 final: X-API-Key is sent same-origin only and conditional sync sends If-None-Match, treating 304 as a no-op for comic-feed and opds-pse', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-etag-'))
  const filesDir = path.join(root, 'files')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  const pluginsDir = path.join(root, 'plugins')
  for (const dir of [filesDir, capturesDir, exportsDir, pluginsDir]) fs.mkdirSync(dir, { recursive: true })

  const seen = { feedKey: [], feedNoneMatch: [], opdsKey: [], opdsNoneMatch: [] }
  const cdnSrv = await startHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(TINY_PNG)
  })
  const srv = await startHttpServer((req, res) => {
    if (req.url === '/feed.json') {
      seen.feedKey.push(req.headers['x-api-key'])
      seen.feedNoneMatch.push(req.headers['if-none-match'])
      if (req.headers['if-none-match'] === '"f1"') {
        res.writeHead(304, { etag: '"f1"' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: '"f1"' })
      res.end(JSON.stringify({
        moonbeamComicFeed: 1,
        title: 'Feed Series',
        chapters: [{ remoteId: 'f-ch-1', title: 'F1', pages: [{ url: `${cdnSrv.origin}/f1.png` }] }]
      }))
      return
    }
    if (req.url === '/opds/feed') {
      seen.opdsKey.push(req.headers['x-api-key'])
      seen.opdsNoneMatch.push(req.headers['if-none-match'])
      if (req.headers['if-none-match'] === '"o1"') {
        res.writeHead(304, { etag: '"o1"' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/atom+xml', etag: '"o1"' })
      res.end(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>urn:opds:series:1</id>
  <title>OPDS Series</title>
  <entry>
    <id>urn:opds:book:1</id>
    <title>Vol 1</title>
    <link rel="http://vaemendis.net/opds-pse/stream" href="${srv.origin}/opds/pages/{pageNumber}" type="image/png" pse:count="1"/>
  </entry>
</feed>`)
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = {
      getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' })
    }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)
    const allowedOrigins = new Set([srv.origin, cdnSrv.origin])
    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      pluginManager,
      comicCache,
      checkHostSafety: async (url) => allowedOrigins.has(url.origin),
      createConnection: (rootUrl) => async (url) => {
        if (!allowedOrigins.has(url.origin) || url.origin !== rootUrl.origin) throw new Error('blocked')
        return {}
      }
    })

    service.saveAuth('builtin:comic-feed', { xApiKey: 'key-123' })
    service.saveAuth('builtin:opds-pse', { xApiKey: 'key-123' })

    const feed = await service.importComicUrl(`${srv.origin}/feed.json`)
    assert.ok(seen.feedKey.length > 0 && seen.feedKey.every((k) => k === 'key-123'), 'X-API-Key must be sent on same-origin comic-feed requests')
    assert.equal(feed.manifest.sourceMeta.etag, '"f1"')
    const servedPage = await service.serveRemotePage(feed.doc.id, 1)
    assert.equal(servedPage.mime, 'image/png')
    await new Promise((resolve) => setTimeout(resolve, 5))
    const feedSynced = await service.syncComicSource(feed.doc.id)
    assert.equal(seen.feedNoneMatch.at(-1), '"f1"')
    assert.equal(feedSynced.addedChapters, 0)
    assert.equal(feedSynced.manifest.chapters.length, feed.manifest.chapters.length)
    assert.equal(feedSynced.manifest.sourceMeta.newChapterCount, 0)
    assert.equal(feedSynced.manifest.sourceMeta.etag, '"f1"')
    assert.ok(feedSynced.manifest.sourceMeta.lastSyncedAt > feed.manifest.sourceMeta.lastSyncedAt)
    assert.ok(
      feedSynced.manifest.pages.find((p) => p.index === 1).locator.cachedFile,
      'cached page must survive a 304 sync'
    )

    const opds = await service.importComicUrl(`${srv.origin}/opds/feed`, 'builtin:opds-pse')
    assert.ok(seen.opdsKey.length > 0 && seen.opdsKey.every((k) => k === 'key-123'), 'X-API-Key must be sent on same-origin OPDS requests')
    assert.equal(opds.manifest.sourceMeta.etag, '"o1"')
    const opdsSynced = await service.syncComicSource(opds.doc.id)
    assert.equal(seen.opdsNoneMatch.at(-1), '"o1"')
    assert.equal(opdsSynced.addedChapters, 0)
    assert.equal(opdsSynced.manifest.chapters.length, opds.manifest.chapters.length)
  } finally {
    await srv.close()
    await cdnSrv.close()
    await server.close()
  }
})

test('Stage 2 final: fetchSafeHttpResponse strips X-API-Key on cross-origin redirect while keeping it same-origin', async () => {
  const server = await createDesktopModuleLoader(false)
  const seenB = []
  const srvB = await startHttpServer((req, res) => {
    seenB.push({ ...req.headers })
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(TINY_PNG)
  })
  const seenA = []
  const srvA = await startHttpServer((req, res) => {
    seenA.push({ ...req.headers })
    if (req.url === '/same') {
      res.writeHead(302, { location: '/final' })
      res.end()
      return
    }
    if (req.url === '/cross') {
      res.writeHead(302, { location: `${srvB.origin}/img.png` })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  try {
    const { fetchSafeHttpResponse } = await server.ssrLoadModule('/src/main/sites/siteConnection.ts')
    const allowedOrigins = new Set([srvA.origin, srvB.origin])
    const opts = {
      checkHostSafety: async (url) => allowedOrigins.has(url.origin),
      createConnection: (root) => async (url) => {
        if (!allowedOrigins.has(url.origin) || url.origin !== root.origin) throw new Error('blocked')
        return {}
      },
      headers: { 'X-API-Key': 'key-123', Authorization: 'Bearer t', Cookie: 'a=b' }
    }
    await fetchSafeHttpResponse({ ...opts, url: `${srvA.origin}/same` })
    assert.equal(seenA.at(-1)['x-api-key'], 'key-123')
    await fetchSafeHttpResponse({ ...opts, url: `${srvA.origin}/cross` })
    assert.equal(seenB.length, 1)
    assert.equal(seenB[0]['x-api-key'], undefined)
    assert.equal(seenB[0].authorization, undefined)
    assert.equal(seenB[0].cookie, undefined)
  } finally {
    await srvA.close()
    await srvB.close()
    await server.close()
  }
})

test('Stage 2 final: rateLimitMs spaces remote page fetches per document in ComicRemoteService', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-rate-'))
  const filesDir = path.join(root, 'files')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  const pluginsDir = path.join(root, 'plugins')
  for (const dir of [filesDir, capturesDir, exportsDir, pluginsDir]) fs.mkdirSync(dir, { recursive: true })

  const hits = []
  const cdnSrv = await startHttpServer((req, res) => {
    hits.push(Date.now())
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(TINY_PNG)
  })
  const srv = await startHttpServer((req, res) => {
    if (req.url === '/series.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        moonbeamComicFeed: 1,
        title: 'Throttled',
        chapters: [{
          remoteId: 'r-ch',
          title: 'R1',
          pages: [1, 2, 3].map((n) => ({ url: `${cdnSrv.origin}/p${n}.png` }))
        }]
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = {
      getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' })
    }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)
    const allowedOrigins = new Set([srv.origin, cdnSrv.origin])
    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      pluginManager,
      comicCache,
      checkHostSafety: async (url) => allowedOrigins.has(url.origin),
      createConnection: (rootUrl) => async (url) => {
        if (!allowedOrigins.has(url.origin) || url.origin !== rootUrl.origin) throw new Error('blocked')
        return {}
      }
    })

    const imported = await service.importComicUrl(`${srv.origin}/series.json`)
    const manifestPath = path.join(filesDir, `${imported.doc.id}-assets`, 'comic.json')
    const stored = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    stored.sourceMeta.rateLimitMs = 150
    fs.writeFileSync(manifestPath, JSON.stringify(stored))
    comicCache.invalidate(imported.doc.id)

    await Promise.all([1, 2, 3].map((n) => service.serveRemotePage(imported.doc.id, n)))
    assert.equal(hits.length, 3)
    hits.sort((a, b) => a - b)
    for (let i = 1; i < hits.length; i++) {
      assert.ok(hits[i] - hits[i - 1] >= 120, `remote fetch gap ${hits[i] - hits[i - 1]}ms must respect rateLimitMs`)
    }
  } finally {
    await srv.close()
    await cdnSrv.close()
    await server.close()
  }
})

test('Stage 2 final parity: native auth/lock/encoding fixes, reader and online-sheet race guards, newChapterCount & new-badge UI, and comics:source badge', () => {
  const readRel = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  const kotlin = (rel) => readRel(`android/app/src/main/java/com/moonbeam/reader/${rel}`)
  const sliceKotlinFn = (src, name) => {
    const start = src.indexOf(`fun ${name}(`)
    assert.ok(start >= 0, `${name} must exist`)
    const next = src.slice(start + 1).search(/\n {4}(?:private |internal |suspend )*fun /)
    return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next)
  }
  const sliceTsFn = (src, name) => {
    const start = src.indexOf(`const ${name} = async`)
    assert.ok(start >= 0, `${name} must exist`)
    const next = src.slice(start + 1).search(/\n {2}const /)
    return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next)
  }

  // Native: X-API-Key parity, manifest lock cleanup on delete, and Uri-encoded GitHub installs
  const comicAuthKt = kotlin('ComicAuthStore.kt')
  const comicArchiveKt = kotlin('ComicArchive.kt')
  const mainActivityKt = kotlin('MainActivity.kt')
  const pluginStoreKt = kotlin('PluginStore.kt')
  assert.match(sliceKotlinFn(comicAuthKt, 'buildAuthHeaders'), /"xApiKey"[\s\S]*?"X-API-Key"/)
  assert.match(comicArchiveKt, /fun removeManifestLock\(docId:\s*String\)\s*\{\s*manifestLocks\.remove\(docId\)\s*\}/)
  assert.match(
    mainActivityKt,
    /"doc:delete"\s*->\s*\{[\s\S]*?ComicArchive\.withManifestLock\(docId\)[\s\S]*?ComicArchive\.removeManifestLock\(docId\)/
  )
  const githubInstall = sliceKotlinFn(pluginStoreKt, 'installFromGithubRepo')
  assert.match(githubInstall, /split\('\/'\)\.joinToString\("\/"\)\s*\{\s*android\.net\.Uri\.encode\(it\)\s*\}/)
  assert.ok(
    (githubInstall.match(/android\.net\.Uri\.encode/g) ?? []).length >= 4,
    'installFromGithubRepo must encode profile and adapter/source path segments'
  )

  // Shared desktop/mobile reader and sheet fixes
  const desktopReader = readRel('src/renderer/src/components/ComicReader.tsx')
  const mobileReader = readRel('src/mobile/components/MobileComicReader.tsx')
  for (const [name, src] of [
    ['ComicReader.tsx', desktopReader],
    ['MobileComicReader.tsx', mobileReader]
  ]) {
    assert.match(src, /if \(hasRemap\) \{[\s\S]{0,200}?prevFrameHeightsRef\.current\.clear\(\)/, `${name} must clear frame heights on remap`)
    assert.match(src, /\}, \[[^\]]*\bloadingChapterId\b[^\]]*\]\)/, `${name} must retry pageJump after in-flight chapter load`)
    assert.match(
      src,
      /resolveComicPrefs\(docId,\s*sampleDims,\s*\{\s*direction:\s*\w+\.sourceMeta\?\.defaultDirection,\s*mode:\s*\w+\.sourceMeta\?\.defaultMode\s*\}\)/,
      `${name} must pass remote defaultDirection/defaultMode to resolveComicPrefs`
    )
  }

  const desktopModals = readRel('src/renderer/src/components/ComicOnlineModals.tsx')
  const mobileSheets = readRel('src/mobile/components/MobileComicOnlineSheets.tsx')
  for (const [name, src] of [
    ['ComicOnlineModals.tsx', desktopModals],
    ['MobileComicOnlineSheets.tsx', mobileSheets]
  ]) {
    for (const fn of ['handleSyncCatalog', 'handleDownload', 'handleClearCache']) {
      const body = sliceTsFn(src, fn)
      assert.ok(
        (body.match(/refreshEpochRef\.current \+= 1/g) ?? []).length >= 2,
        `${name} ${fn} must bump refreshEpochRef before and after its await`
      )
    }
    assert.match(src, /新增 \+\$\{[^}]*newChapterCount/, `${name} must show newChapterCount pill`)
  }

  // Shelf new-chapter badges on remote comic cards (desktop + mobile)
  const shelfChecks = [
    ['src/renderer/src/App.tsx', /remoteComicNewCounts/],
    ['src/renderer/src/components/Bookshelf.tsx', /book-card-new-badge[\s\S]*?remoteComicNewCounts|remoteComicNewCounts[\s\S]*?book-card-new-badge/],
    ['src/mobile/MobileApp.tsx', /remoteComicNewCounts/],
    ['src/mobile/components/MobileBookshelf.tsx', /m-shelf-new-badge[\s\S]*?remoteComicNewCounts|remoteComicNewCounts[\s\S]*?m-shelf-new-badge/]
  ]
  for (const [rel, re] of shelfChecks) {
    assert.match(readRel(rel), re, `${rel} must track and render remoteComicNewCounts`)
  }

  // Android lastQueriedSourceId is set by getAuth and never wiped inside http.request
  const androidServiceSrc = readRel('src/mobile/comics/androidComicService.ts')
  assert.doesNotMatch(androidServiceSrc, /const queriedSourceId = lastQueriedSourceId;\s*lastQueriedSourceId = undefined/)
  assert.match(androidServiceSrc, /getAuth:[\s\S]*?lastQueriedSourceId\s*=\s*!pinnedSourceId/)

  // Mobile plugin sheet badges comics:source plugins in installed and marketplace views
  const pluginsSheet = readRel('src/mobile/components/MobilePluginsSheet.tsx')
  assert.ok(
    (pluginsSheet.match(/m-plugin-badge is-comic-source/g) ?? []).length >= 2,
    'MobilePluginsSheet must render the comics:source badge in both card and detail views'
  )
  assert.match(pluginsSheet, /permissions\.includes\('comics:source'\)/)
  assert.match(readRel('src/mobile/styles/mobile.css'), /\.m-plugin-badge\.is-site-adapter,\s*\.m-plugin-badge\.is-comic-source/)
})

test('Stage 2 final: plugin notModified preserves the returned etag and falls back to the request etag', async () => {
  const server = await createModuleLoader()
  try {
    const { compilePluginComicAdapter } = await server.ssrLoadModule('/src/shared/comics/pluginSource.ts')
    const ctx = {
      getAuth: () => ({}),
      fetchText: async (url) => ({ status: 200, url, headers: {}, text: '' }),
      fetchJson: async (url) => ({ status: 200, url, headers: {}, data: {} }),
      parseHtml: () => null,
      parseXml: () => null,
      resolveUrl: () => null,
      encodeBase64: (t) => t,
      detectChallenge: () => null
    }
    const adapterWith = (id, returned) => compilePluginComicAdapter({
      id,
      urlPatterns: ['^https://h\\.example/'],
      adapterCode: `module.exports = {
        fetchSeries: async () => (${returned}),
        fetchChapterPages: async () => []
      }`
    })
    const withEtag = await adapterWith('plugin-p2', "{ notModified: true, etag: '\"p2\"' }").fetchSeries(
      'https://h.example/a.json',
      ctx,
      { etag: '"p1"' }
    )
    assert.deepEqual(withEtag, { title: '', chapters: [], notModified: true, etag: '"p2"' })

    const fallback = await adapterWith('plugin-fallback-etag', '{ notModified: true }').fetchSeries(
      'https://h.example/a.json',
      ctx,
      { etag: '"p1"' }
    )
    assert.deepEqual(fallback, { title: '', chapters: [], notModified: true, etag: '"p1"' })
  } finally {
    await server.close()
  }
})

test('Stage 2 final: docRateLimiters follows rateLimitMs changes, clearing on 0 and recreating on new intervals', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-rate-change-'))
  const filesDir = path.join(root, 'files')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  const pluginsDir = path.join(root, 'plugins')
  for (const dir of [filesDir, capturesDir, exportsDir, pluginsDir]) fs.mkdirSync(dir, { recursive: true })

  const hits = []
  const cdnSrv = await startHttpServer((req, res) => {
    hits.push({ url: req.url, at: Date.now() })
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(TINY_PNG)
  })
  const srv = await startHttpServer((req, res) => {
    if (req.url === '/series.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        moonbeamComicFeed: 1,
        title: 'Rate Change',
        chapters: [{
          remoteId: 'rc-ch',
          title: 'RC1',
          pages: [1, 2, 3, 4, 5, 6].map((n) => ({ url: `${cdnSrv.origin}/rc${n}.png` }))
        }]
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = {
      getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' })
    }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)
    const allowedOrigins = new Set([srv.origin, cdnSrv.origin])
    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      pluginManager,
      comicCache,
      checkHostSafety: async (url) => allowedOrigins.has(url.origin),
      createConnection: (rootUrl) => async (url) => {
        if (!allowedOrigins.has(url.origin) || url.origin !== rootUrl.origin) throw new Error('blocked')
        return {}
      }
    })

    const imported = await service.importComicUrl(`${srv.origin}/series.json`)
    const manifestPath = path.join(filesDir, `${imported.doc.id}-assets`, 'comic.json')
    const setRateLimit = (ms) => {
      const stored = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      if (ms === undefined) delete stored.sourceMeta.rateLimitMs
      else stored.sourceMeta.rateLimitMs = ms
      fs.writeFileSync(manifestPath, JSON.stringify(stored))
      comicCache.invalidate(imported.doc.id)
    }
    const servePair = async (first, second) => {
      hits.length = 0
      await Promise.all([service.serveRemotePage(imported.doc.id, first), service.serveRemotePage(imported.doc.id, second)])
      const times = hits.map((h) => h.at).sort((a, b) => a - b)
      return times[1] - times[0]
    }

    setRateLimit(300)
    assert.ok(await servePair(1, 2) >= 270, 'initial 300ms limit must space fetches')

    setRateLimit(undefined)
    assert.ok(await servePair(3, 4) < 150, 'clearing rateLimitMs must drop the cached limiter')

    setRateLimit(200)
    const newIntervalGap = await servePair(5, 6)
    assert.ok(newIntervalGap >= 170 && newIntervalGap < 260, `a new interval must replace the cached limiter (gap ${newIntervalGap}ms, expected ~200ms)`)
  } finally {
    await srv.close()
    await cdnSrv.close()
    await server.close()
  }
})

test('Stage 3 visual comic import restored: original Bookshelf and form layouts with DocSite-style capsules and contrast safety', () => {
  const readRel = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  const desktopModals = readRel('src/renderer/src/components/ComicOnlineModals.tsx')
  const mobileSheets = readRel('src/mobile/components/MobileComicOnlineSheets.tsx')
  const desktopComicCss = readRel('src/renderer/src/styles/comic.css')
  const mobileCss = readRel('src/mobile/styles/mobile.css')
  const shelfControls = readRel('src/renderer/src/components/BookshelfControls.tsx')
  const shelfControlsCss = readRel('src/renderer/src/styles/bookshelf-controls.css')
  const mobileBookshelf = readRel('src/mobile/components/MobileBookshelf.tsx')

  // Artwork and 2x2 tile grid are gone
  assert.ok(!fs.existsSync(path.join(REPO_ROOT, 'src/renderer/src/components/ComicImportArtwork.tsx')), 'ComicImportArtwork.tsx must be deleted')
  assert.ok(!shelfControls.includes('ComicImportArtwork') && !shelfControls.includes('shelf-add-grid'), 'desktop Bookshelf has no tile grid')
  assert.ok(!mobileBookshelf.includes('ComicImportArtwork') && !mobileBookshelf.includes('m-import-tile'), 'mobile Bookshelf has no tile art')
  assert.ok(!shelfControlsCss.includes('shelf-add-tile') && !shelfControlsCss.includes('shelf-add-grid'), 'desktop CSS has no tile rules')
  assert.ok(!mobileCss.includes('m-import-tile-art') && !mobileCss.includes('m-comic-url-hero'), 'mobile CSS has no Pass-1 leftovers')

  // Bookshelf `+` entry: unified 3-row menu with inline `添加漫画` sub-panel
  for (const label of ['选择文件…', '本地漫画目录…', '粘贴链接…', '浏览漫画源']) {
    assert.ok(shelfControls.includes(label), `desktop Bookshelf keeps ${label}`)
  }
  for (const removed of ['添加漫画…', '漫画网址…', 'OPDS 书库…']) {
    assert.ok(!shelfControls.includes(removed), `desktop + menu no longer nests ${removed}`)
  }
  assert.ok(shelfControls.includes('className="shelf-add-choice"'), 'desktop Bookshelf keeps shelf-add-choice rows')
  assert.ok(shelfControlsCss.includes('width: min(216px, calc(100vw - 24px));') && shelfControlsCss.includes('padding: 6px;'), 'desktop add panel is back to 216px / 6px padding')
  assert.ok(mobileBookshelf.includes('CBZ') && mobileBookshelf.includes('PDF / MD / EPUB / DOCX / TXT / CBZ'), 'mobile local file option lists CBZ')
  assert.ok(mobileBookshelf.includes('m-import-options') && mobileBookshelf.includes('m-import-option-icon') && mobileBookshelf.includes('m-import-option-text'), 'mobile keeps the original vertical import list')
  assert.match(mobileCss, /\.m-import-options \{\s*display: flex;\s*flex-direction: column;\s*gap: 10px;\s*\}/, 'mobile import list CSS is the original single column')
  assert.ok(mobileBookshelf.includes('remoteComicNewCount'), 'Stage 2 remote new-count badge stays on mobile cards')

  // Online comic import: original form structure with SelectMenu / MobileSelect
  assert.ok(desktopModals.includes('<label htmlFor="comic-import-url-input">漫画地址</label>'), 'desktop keeps the URL label')
  assert.ok(desktopModals.includes('<SelectMenu') && desktopModals.includes('comic-source-select'), 'desktop keeps the SelectMenu source picker')
  assert.ok(desktopModals.includes('disabled={importing || savingAuth}') && desktopModals.includes('导入漫画'), 'desktop keeps busy guards and the original submit label')
  assert.ok(mobileSheets.includes('<MobileSelect') && mobileSheets.includes('sourceSelectGroups'), 'mobile keeps the MobileSelect source picker')
  assert.ok(mobileSheets.includes('导入漫画') && mobileSheets.includes('漫画地址'), 'mobile keeps the original labels')

  for (const [name, src] of [
    ['ComicOnlineModals.tsx', desktopModals],
    ['MobileComicOnlineSheets.tsx', mobileSheets]
  ]) {
    for (const pill of ['OPDS 1.2', 'Comic Feed', '插件扩展', '本地加密', '同源隔离', '按需加载', '离线缓存']) {
      assert.ok(src.includes(pill), `${name} renders capsule ${pill}`)
    }
    assert.ok(src.includes('role="status"'), `${name} keeps the status live region`)
    assert.ok(src.includes('已指定：') && src.includes('已匹配：'), `${name} shows specified and matched capsules`)
    assert.ok(src.includes('解析目录中…'), `${name} shows the importing capsule`)
    assert.ok(src.includes('refreshEpochRef') === false || src.includes('refreshEpochRef.current'), `${name} keeps Stage 2 epoch guards`)
    assert.ok(!src.includes('支持内置 Comic Feed JSON、OPDS-PSE（如 Komga / Kavita）及已安装的漫画图源插件'), `${name} removed the verbose source hint`)
    assert.ok(!src.includes('凭据仅在本地主进程安全加密存储'), `${name} removed the verbose auth note`)
    assert.ok(!src.includes('章节图片支持按需加载与离线缓存'), `${name} removed the verbose footer note`)
    assert.ok(src.includes('请在上方「漫画图源」下拉框选择对应图源后展开「图源凭据设置」配置账号、Token 或 Cookie。') || src.includes('请在上方「漫画图源」选择对应图源后展开「图源凭据设置」配置账号、Token 或 Cookie。'), `${name} keeps the original auth error hint`)
  }
  assert.ok(desktopModals.includes('comic-caps') && desktopModals.includes('comic-cap'), 'desktop uses the comic capsule classes')
  assert.ok(mobileSheets.includes('m-link-caps') && mobileSheets.includes('m-link-cap'), 'mobile reuses the DocSite link capsule classes')

  // DocSite-style capsule CSS, verbatim
  assert.match(desktopComicCss, /\.comic-cap \{\s*display: inline-flex; align-items: center; gap: 4px;\s*height: 22px; padding: 0 8px; border-radius: 999px;\s*background: var\(--bg-muted\); color: var\(--text-secondary\);\s*font-size: var\(--ui-text-12\); white-space: nowrap;\s*\}/, 'desktop capsule matches the 22px DocSite style')
  assert.match(desktopComicCss, /\.comic-cap\.is-native \{ background: var\(--accent-soft\); color: var\(--accent\); \}/, 'desktop native capsule uses soft accent')
  assert.ok(desktopComicCss.includes('.comic-url-input-wrap') && desktopComicCss.includes('.comic-url-input-icon'), 'desktop keeps the icon-wrapped URL input')
  assert.ok(!desktopComicCss.includes('.comic-source-card') && !desktopComicCss.includes('.comic-url-hero') && !desktopComicCss.includes('.comic-footer-traits') && !desktopComicCss.includes('.comic-security-strip'), 'desktop comic CSS has no Pass-1 leftovers')
  assert.ok(!desktopComicCss.includes('max-width: 500px'), 'desktop modal keeps the original 580px width')
  assert.ok(!mobileCss.includes('.m-comic-source-card') && !mobileCss.includes('.m-comic-footer-traits') && !mobileCss.includes('.m-comic-security-strip') && !mobileCss.includes('.m-comic-caps'), 'mobile comic CSS has no Pass-1 leftovers')
  assert.match(mobileCss, /\.m-comic-sheet-note \.m-link-caps \{ justify-content: center; \}/, 'mobile footer capsules are centered')

  // Contrast safety: --accent-text never on soft/transparent backgrounds
  const ruleBodies = (css, className) => {
    const re = new RegExp(`\\.${className}(?![\\w-])`)
    const out = []
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (re.test(m[1])) out.push(m[2])
    }
    return out
  }
  for (const [css, classes] of [
    [desktopComicCss, ['comic-cap']],
    [mobileCss, ['m-link-cap']]
  ]) {
    for (const cls of classes) {
      const bodies = ruleBodies(css, cls)
      assert.ok(bodies.length > 0, `.${cls} must have styles`)
      for (const body of bodies) {
        assert.ok(!/color:\s*var\(--accent-text/.test(body), `.${cls} must not use --accent-text on soft backgrounds`)
      }
    }
  }
})

test('OPDS 1.2 catalog parser: Komga catalog, series list, PSE chapters with navigation-marked self link, and OpenSearch templates', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const opds = await server.ssrLoadModule('/src/shared/comics/opdsCatalog.ts')
    const parse = (xml) => mods.platform.parseXml(xml)
    const base = 'http://komga.example.com:25600/opds/v1.2/catalog'

    const catalogXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:komga:root</id>
  <title>Komga</title>
  <link rel="self" href="/opds/v1.2/catalog" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="start" href="/opds/v1.2/catalog" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="search" href="/opds/v1.2/search/opensearch.xml" type="application/opensearchdescription+xml"/>
  <entry>
    <id>urn:komga:libraries</id>
    <title>Libraries</title>
    <link rel="subsection" href="/opds/v1.2/libraries" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  </entry>
  <entry>
    <id>urn:komga:series-all</id>
    <title>All series</title>
    <link rel="subsection" href="/opds/v1.2/series" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  </entry>
</feed>`
    const root = opds.parseOpdsCatalogFeed(parse(catalogXml), base)
    assert.equal(root.feed.title, 'Komga')
    assert.equal(root.feed.canImportFeed, false)
    assert.equal(root.feed.entries.length, 2)
    assert.equal(root.feed.entries[0].kind, 'navigation')
    assert.equal(root.feed.entries[0].href, 'http://komga.example.com:25600/opds/v1.2/libraries')
    assert.equal(root.openSearchDescUrl, 'http://komga.example.com:25600/opds/v1.2/search/opensearch.xml')
    assert.equal(root.feed.startUrl, 'http://komga.example.com:25600/opds/v1.2/catalog')

    const seriesXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>urn:komga:series-list</id>
  <title>Series</title>
  <link rel="self" href="/opds/v1.2/series" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="next" href="/opds/v1.2/series?page=2" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <entry>
    <id>urn:komga:series:63</id>
    <title>Bleach</title>
    <link rel="subsection" href="/opds/v1.2/series/63" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
    <link rel="http://opds-spec.org/image/thumbnail" href="/api/v1/series/63/thumbnail" type="image/jpeg"/>
    <link rel="http://opds-spec.org/image" href="/api/v1/series/63/thumbnail" type="image/jpeg"/>
  </entry>
</feed>`
    const series = opds.parseOpdsCatalogFeed(parse(seriesXml), 'http://komga.example.com:25600/opds/v1.2/series')
    assert.equal(series.feed.nextUrl, 'http://komga.example.com:25600/opds/v1.2/series?page=2')
    assert.equal(series.feed.entries[0].kind, 'navigation')
    assert.equal(series.feed.entries[0].thumbnailUrl, 'http://komga.example.com:25600/api/v1/series/63/thumbnail')
    assert.equal(series.feed.coverUrl, 'http://komga.example.com:25600/api/v1/series/63/thumbnail')

    const chaptersXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>urn:komga:series:63</id>
  <title>Bleach</title>
  <subtitle>&lt;p&gt;Soul Reaper &lt;b&gt;story&lt;/b&gt;&lt;/p&gt;</subtitle>
  <link rel="self" href="/opds/v1.2/series/63" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="up" href="/opds/v1.2/series" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <entry>
    <id>urn:komga:book:101</id>
    <title>Volume 1</title>
    <updated>2026-01-02T03:04:05Z</updated>
    <author><name>Tite Kubo</name></author>
    <link rel="http://vaemendis.net/opds-pse/stream" href="/opds/v1.2/books/101/pages/{pageNumber}" type="image/jpeg" pse:count="32"/>
    <link rel="http://opds-spec.org/image/thumbnail" href="/api/v1/books/101/thumbnail" type="image/jpeg"/>
  </entry>
  <entry>
    <id>urn:komga:book:102</id>
    <title>Volume 2</title>
    <link rel="http://vaemendis.net/opds-pse/stream" href="/opds/v1.2/books/102/pages/%7BpageNumber%7D" type="image/jpeg" pse:count="28"/>
  </entry>
</feed>`
    const chapters = opds.parseOpdsCatalogFeed(parse(chaptersXml), 'http://komga.example.com:25600/opds/v1.2/series/63')
    assert.equal(chapters.feed.canImportFeed, true)
    assert.equal(chapters.feed.importableChapterCount, 2)
    assert.equal(chapters.feed.importablePageCount, 60)
    assert.equal(chapters.feed.entries[0].kind, 'book')
    assert.equal(chapters.feed.entries[0].streamable, true)
    assert.equal(chapters.feed.entries[0].pageCount, 32)
    assert.equal(chapters.feed.entries[0].href, 'http://komga.example.com:25600/opds/v1.2/books/101/pages/{pageNumber}')
    assert.equal(chapters.feed.entries[0].author, 'Tite Kubo')
    assert.equal(chapters.feed.entries[0].thumbnailUrl, 'http://komga.example.com:25600/api/v1/books/101/thumbnail')
    assert.equal(chapters.feed.subtitle, 'Soul Reaper story')
    assert.equal(chapters.feed.upUrl, 'http://komga.example.com:25600/opds/v1.2/series')

    const osXml = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Komga</ShortName>
  <Url type="application/atom+xml" template="http://komga.example.com:25600/opds/v1.2/search?query={searchTerms}"/>
  <Url type="text/html" template="http://komga.example.com:25600/search?q={searchTerms}"/>
</OpenSearchDescription>`
    const osTemplate = opds.parseOpenSearchTemplate(parse(osXml), 'http://komga.example.com:25600/opds/v1.2/search/opensearch.xml')
    assert.equal(osTemplate, 'http://komga.example.com:25600/opds/v1.2/search?query={searchTerms}')
    assert.equal(opds.expandOpenSearchTemplate(osTemplate, '  one piece  '), 'http://komga.example.com:25600/opds/v1.2/search?query=one%20piece')
    assert.equal(opds.expandOpenSearchTemplate(osTemplate, '   '), null)

    assert.throws(() => opds.parseOpdsCatalogFeed(parse('<html><body/></html>'), base), (err) => err.code === 'ERR_NOT_SUPPORTED')
    assert.equal(opds.normalizeOpdsCatalogUrl('http://a.example/opds#frag'), 'http://a.example/opds')
    assert.equal(opds.getOpdsLibraryAuthScopeId(' lib-1 '), 'opds-lib:lib-1')
  } finally {
    await server.close()
  }
})

test('OPDS 1.2 Suwayomi OpenSearch: relative template resolves against the feed and expands {searchTerms}, %7BsearchTerms%7D and optional placeholders', async () => {
  const server = await createModuleLoader()
  try {
    const mods = await loadComicSourceModules(server)
    const opds = await server.ssrLoadModule('/src/shared/comics/opdsCatalog.ts')
    const parse = (xml) => mods.platform.parseXml(xml)
    const base = 'http://suwayomi.example.com:4567/api/opds/v1.2/library'

    const catalogXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>urn:suwayomi:library</id>
  <title>Suwayomi Library</title>
  <link rel="search" href="/api/opds/v1.2/library/search?query={searchTerms}" type="application/atom+xml"/>
  <entry>
    <id>urn:suwayomi:series:1</id>
    <title>Kaguya</title>
    <link rel="subsection" href="/api/opds/v1.2/series/1" type="application/atom+xml;profile=opds-catalog"/>
  </entry>
</feed>`
    const parsed = opds.parseOpdsCatalogFeed(parse(catalogXml), base)
    assert.equal(parsed.openSearchDescUrl, undefined)
    assert.equal(parsed.feed.searchTemplate, 'http://suwayomi.example.com:4567/api/opds/v1.2/library/search?query={searchTerms}')
    assert.equal(
      opds.expandOpenSearchTemplate(parsed.feed.searchTemplate, 'kaguya'),
      'http://suwayomi.example.com:4567/api/opds/v1.2/library/search?query=kaguya'
    )
    assert.equal(
      opds.expandOpenSearchTemplate('http://a.example/s?q=%7BsearchTerms%7D&lang=en&page={startPage?}', ' x&y '),
      'http://a.example/s?q=x%26y&lang=en&page='
    )
    assert.equal(opds.expandOpenSearchTemplate('javascript:{searchTerms}', 'x'), null)

    const osXml = `<?xml version="1.0"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <Url type="application/atom+xml" template="/api/opds/v1.2/library/series?query={searchTerms}&amp;lang=en"/>
</OpenSearchDescription>`
    const template = opds.parseOpenSearchTemplate(parse(osXml), base)
    assert.equal(template, 'http://suwayomi.example.com:4567/api/opds/v1.2/library/series?query={searchTerms}&lang=en')
    assert.equal(
      opds.expandOpenSearchTemplate(template, 'one piece'),
      'http://suwayomi.example.com:4567/api/opds/v1.2/library/series?query=one%20piece&lang=en'
    )
  } finally {
    await server.close()
  }
})

test('OPDS libraries: per-library credential isolation, browse/thumbnail/import/sync/page/download/delete authenticate with the library scope only', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-opds-lib-'))
  const filesDir = path.join(root, 'files')
  const pluginsDir = path.join(root, 'plugins')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  for (const dir of [filesDir, pluginsDir, capturesDir, exportsDir]) fs.mkdirSync(dir, { recursive: true })

  const basic = `Basic ${Buffer.from('admin:secret').toString('base64')}`
  const seen = { a: [], b: [], c: [] }
  const feedXml = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
${body}
</feed>`
  const srvA = await startHttpServer((req, res) => {
    seen.a.push({ url: req.url, authorization: req.headers.authorization })
    if (req.headers.authorization !== basic) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="A"' })
      res.end('Unauthorized')
      return
    }
    const base = srvA.origin
    if (req.url === '/opds/root') {
      res.writeHead(200, { 'content-type': 'application/atom+xml' })
      res.end(feedXml(`<id>urn:a:root</id><title>Library A</title>
<entry><id>urn:a:series</id><title>Series</title><link rel="subsection" href="/opds/series" type="application/atom+xml;profile=opds-catalog;kind=navigation"/></entry>`))
      return
    }
    if (req.url === '/opds/series') {
      res.writeHead(200, { 'content-type': 'application/atom+xml' })
      res.end(feedXml(`<id>urn:a:series-list</id><title>Series</title>
<entry><id>urn:a:book</id><title>Book</title><link rel="subsection" href="/opds/book/1" type="application/atom+xml;profile=opds-catalog;kind=navigation"/><link rel="http://opds-spec.org/image/thumbnail" href="/thumb.png" type="image/png"/></entry>`))
      return
    }
    if (req.url === '/opds/book/1') {
      res.writeHead(200, { 'content-type': 'application/atom+xml' })
      res.end(feedXml(`<id>urn:a:book:1</id><title>Book 1</title>
<entry><id>urn:a:vol:1</id><title>Vol 1</title><link rel="http://vaemendis.net/opds-pse/stream" href="${base}/opds/pages/{pageNumber}" type="image/png" pse:count="2"/></entry>`))
      return
    }
    if (req.url === '/thumb.png' || req.url === '/opds/pages/0' || req.url === '/opds/pages/1') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(TINY_PNG)
      return
    }
    res.writeHead(404)
    res.end()
  })

  const srvB = await startHttpServer((req, res) => {
    seen.b.push({ url: req.url, apiKey: req.headers['x-api-key'] })
    if (req.headers['x-api-key'] !== 'key-b') {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }
    res.writeHead(200, { 'content-type': 'application/atom+xml' })
    res.end(feedXml('<id>urn:b:root</id><title>Library B</title>'))
  })

  const srvC = await startHttpServer((req, res) => {
    seen.c.push({ url: req.url, authorization: req.headers.authorization, apiKey: req.headers['x-api-key'] })
    res.writeHead(200, { 'content-type': 'application/atom+xml' })
    res.end(feedXml('<id>urn:c:root</id><title>Library C</title>'))
  })

  const allowedOrigins = new Set([srvA.origin, srvB.origin, srvC.origin])
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')
    const { OpdsLibraryStore } = await server.ssrLoadModule('/src/main/opdsLibraryStore.ts')
    const { getOpdsLibraryAuthScopeId } = await server.ssrLoadModule('/src/shared/comics/opdsCatalog.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = {
      getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' })
    }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)
    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      opdsLibraryStore: new OpdsLibraryStore(pluginsDir),
      pluginManager,
      comicCache,
      checkHostSafety: async (url) => allowedOrigins.has(url.origin),
      createConnection: (rootUrl) => async (url) => {
        if (!allowedOrigins.has(url.origin) || url.origin !== rootUrl.origin) throw new Error('blocked')
        return {}
      }
    })

    authStore.saveAuth('builtin:opds-pse', { username: 'leak', password: 'global' })

    const libA = service.saveOpdsLibrary({ name: 'A', catalogUrl: `${srvA.origin}/opds/root`, auth: { username: 'admin', password: 'secret' } })
    const libB = service.saveOpdsLibrary({ name: 'B', catalogUrl: `${srvB.origin}/opds/root`, auth: { xApiKey: 'key-b' } })
    const libC = service.saveOpdsLibrary({ name: 'C', catalogUrl: `${srvC.origin}/opds/root` })
    const libNoAuthOnA = service.saveOpdsLibrary({ name: 'A-noauth', catalogUrl: `${srvA.origin}/opds/root` })

    assert.equal(libA.id.length > 0, true)
    assert.deepEqual([...libA.configuredAuthKeys].sort(), ['password', 'username'])
    assert.deepEqual(libC.configuredAuthKeys, [])
    assert.equal(service.listOpdsLibraries().length, 4)
    assert.throws(() => service.saveOpdsLibrary({ name: '  ', catalogUrl: `${srvA.origin}/opds/root` }), /书库名称/)

    // Browse: each library authenticates only with its own credentials
    const rootA = await service.browseOpdsCatalog(libA.id)
    assert.equal(rootA.title, 'Library A')
    assert.equal(rootA.entries[0].kind, 'navigation')
    const seriesA = await service.browseOpdsCatalog(libA.id, `${srvA.origin}/opds/series`)
    assert.equal(seriesA.entries[0].thumbnailUrl, `${srvA.origin}/thumb.png`)
    assert.ok(seen.a.every((r) => r.authorization === basic || r.url === '/opds/root' && r.authorization === undefined), 'library A requests must carry only its own Basic credentials')
    const rootB = await service.browseOpdsCatalog(libB.id)
    assert.equal(rootB.title, 'Library B')
    assert.ok(seen.b.every((r) => r.apiKey === 'key-b'), 'library B must send its own X-API-Key')
    const rootC = await service.browseOpdsCatalog(libC.id)
    assert.equal(rootC.title, 'Library C')
    assert.ok(seen.c.every((r) => r.authorization === undefined && r.apiKey === undefined), 'library C must never receive the global builtin:opds-pse credentials')

    await assert.rejects(service.browseOpdsCatalog(libNoAuthOnA.id).catch((err) => {
      throw err
    }), (err) => err.code === 'ERR_AUTH_REQUIRED')
    service.deleteOpdsLibrary(libNoAuthOnA.id)

    // Thumbnails: same-origin only, valid image data URL
    const thumbA = await service.fetchOpdsThumbnail(libA.id, `${srvA.origin}/thumb.png`)
    assert.ok(thumbA && thumbA.startsWith('data:image/png;base64,'))
    const thumbCrossOrigin = await service.fetchOpdsThumbnail(libC.id, `${srvA.origin}/thumb.png`)
    assert.equal(thumbCrossOrigin, null)
    assert.equal(await service.fetchOpdsThumbnail('missing-library', `${srvA.origin}/thumb.png`), null)

    // Import from the library binds the manifest to its scope and authenticates pages
    const scopeA = getOpdsLibraryAuthScopeId(libA.id)
    const imported = await service.importComicUrl(`${srvA.origin}/opds/book/1`, 'builtin:opds-pse', {
      authScopeId: scopeA,
      opdsLibraryId: libA.id
    })
    assert.equal(imported.manifest.sourceMeta.authScopeId, scopeA)
    assert.equal(imported.manifest.sourceMeta.opdsLibraryId, libA.id)
    assert.equal(imported.manifest.pages.length, 2)

    // Plain URL re-import without options must preserve existing OPDS auth scope and library binding
    const reimportedPlain = await service.importComicUrl(`${srvA.origin}/opds/book/1`, 'builtin:opds-pse')
    assert.equal(reimportedPlain.manifest.sourceMeta.authScopeId, scopeA)
    assert.equal(reimportedPlain.manifest.sourceMeta.opdsLibraryId, libA.id)

    const page1 = await service.serveRemotePage(imported.doc.id, 1)
    assert.deepEqual(Buffer.from(page1.bytes), TINY_PNG)

    // Sync and download keep authenticating with the library scope
    const synced = await service.syncComicSource(imported.doc.id)
    assert.equal(synced.manifest.sourceMeta.authScopeId, scopeA)
    const downloaded = await service.downloadChapters(imported.doc.id)
    assert.equal(downloaded.failed, 0)
    assert.ok(seen.a.filter((r) => r.url.startsWith('/opds/')).every((r) => r.authorization === basic || r.url === '/opds/root'))

    // Deleting a library removes its stored credentials and its entry
    service.deleteOpdsLibrary(libA.id)
    assert.deepEqual(authStore.getAuthMeta(scopeA).configuredKeys, [])
    assert.equal(service.listOpdsLibraries().some((lib) => lib.id === libA.id), false)
    assert.deepEqual(authStore.getAuthMeta('builtin:opds-pse').configuredKeys.sort(), ['password', 'username'], 'global source credentials stay untouched')
  } finally {
    await srvA.close()
    await srvB.close()
    await srvC.close()
    await server.close()
  }
})

test('OPDS browser wiring: desktop and Android entry points, IPC/preload/bridge exposure, Android auth scope, and accent contrast', () => {
  const readRel = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  const shelf = readRel('src/renderer/src/components/BookshelfControls.tsx')
  const bookshelf = readRel('src/renderer/src/components/Bookshelf.tsx')
  const app = readRel('src/renderer/src/App.tsx')
  const desktopModal = readRel('src/renderer/src/components/OpdsBrowserModal.tsx')
  const desktopCss = readRel('src/renderer/src/styles/comic.css')
  const ipc = readRel('src/main/ipc.ts')
  const preload = readRel('src/preload/index.ts')
  const mobileBookshelf = readRel('src/mobile/components/MobileBookshelf.tsx')
  const mobileApp = readRel('src/mobile/MobileApp.tsx')
  const mobileSheet = readRel('src/mobile/components/MobileOpdsBrowserSheet.tsx')
  const mobileCss = readRel('src/mobile/styles/mobile.css')
  const bridge = readRel('src/mobile/nativeBridge.ts')
  const comicArchiveKt = readRel('android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt')

  assert.ok(!shelf.includes('添加漫画…') && shelf.includes('粘贴链接…') && shelf.includes('浏览漫画源'), 'desktop + menu is flat: the nested comic sub-menu is gone')
  assert.ok(bookshelf.includes('onBrowseOpds'), 'Bookshelf threads onBrowseOpds')
  assert.ok(app.includes('OpdsBrowserModal') && app.includes('opdsBrowserOpen') && app.includes('handleOpdsLibraryImported') && app.includes("setOpdsModalState({ open: true, mode: 'add', libraryId: null })"), 'App renders the OPDS browser and opens it in add mode from + menu')

  for (const fragment of ['browseOpdsCatalog', 'fetchOpdsThumbnail', "'builtin:opds-pse'", 'getOpdsLibraryAuthScopeId', 'authScopeId: getOpdsLibraryAuthScopeId(libraryId)', 'downloadComicChapters', 'onComicCacheProgress', '加入书架', '加入并离线下载', '立即阅读', 'expandOpenSearchTemplate', 'saveOpdsLibrary', 'deleteOpdsLibrary']) {
    assert.ok(desktopModal.includes(fragment), `desktop OPDS browser uses ${fragment}`)
  }
  assert.ok(desktopModal.includes('已保存') && desktopModal.includes('清空凭据'), 'desktop credentials show saved badges and a clear action without echoing secrets')

  for (const channel of ['opds:list-libraries', 'opds:save-library', 'opds:delete-library', 'opds:browse-catalog', 'opds:fetch-thumbnail']) {
    assert.ok(ipc.includes(`'${channel}'`) && preload.includes(`'${channel}'`), `${channel} is handled in ipc.ts and exposed in preload`)
  }
  assert.ok(ipc.includes("'comic:import-url', (_e, url: string, sourceId?: string, options?: ComicImportUrlOptions)") && preload.includes("ipcRenderer.invoke('comic:import-url', url, sourceId, options)"), 'comic:import-url forwards scope options')

  assert.ok(!mobileBookshelf.includes('onOpenOpdsBrowser') && mobileBookshelf.includes('浏览漫画源') && mobileBookshelf.includes('粘贴链接'), 'mobile + menu is flat and lists the direct source-center action')
  assert.ok(mobileApp.includes('discoverFocusTarget') && mobileApp.includes("setHomeTab('discover')"), 'MobileApp opens the source center from OPDS shelf cards')
  for (const fragment of ['browseOpdsCatalog', 'fetchOpdsThumbnail', 'importComicUrl', 'opdsLibraryId', '加入并离线下载', '立即阅读', 'expandOpenSearchTemplate']) {
    assert.ok(mobileSheet.includes(fragment), `mobile OPDS sheet uses ${fragment}`)
  }
  for (const fragment of ['listOpdsLibraries', 'saveOpdsLibrary', 'deleteOpdsLibrary', 'browseOpdsCatalog', 'fetchOpdsThumbnail']) {
    assert.ok(bridge.includes(`${fragment}:`), `nativeBridge exposes ${fragment}`)
  }
  assert.ok(bridge.includes('importComicUrl: (url, sourceId, options)') && bridge.includes('importAndroidComicUrl(url, sourceId, invokeNative, options)'), 'Android importComicUrl forwards scope options')
  assert.ok(comicArchiveKt.includes('"authScopeId") ?: SiteHttpClient.optNonBlankString(it, "sourcePluginId")'), 'Android remote asset auth prefers authScopeId')

  const ruleBodies = (css, className) => {
    const re = new RegExp(`\\.${className}(?![\\w-])`)
    const out = []
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (re.test(m[1])) out.push(m[2])
    }
    return out
  }
  for (const [css, classes] of [
    [desktopCss, ['opds-page-pill', 'opds-entry-sub', 'opds-import-status']],
    [mobileCss, ['m-opds-status', 'm-opds-entry-title']]
  ]) {
    for (const cls of classes) {
      const bodies = ruleBodies(css, cls)
      assert.ok(bodies.length > 0, `.${cls} must have styles`)
      for (const body of bodies) {
        assert.ok(!/color:\s*var\(--accent-text/.test(body), `.${cls} must not use --accent-text on soft backgrounds`)
      }
    }
  }
  assert.ok(mobileSheet.includes('m-opds-sheet') && mobileCss.includes('.m-opds-sheet') && desktopCss.includes('.opds-browser-panel'), 'OPDS browser styles exist on both platforms')
})

test('OPDS Stage 2 polish: mixed book feed detection, cache shortcut, MobileSelect, back stack, and Android scope preservation', async () => {
  const server = await createModuleLoader()
  try {
    const { isLikelyMixedBookFeed } = await server.ssrLoadModule('/src/shared/comics/opdsCatalog.ts')

    const streamBook = { id: 'b1', title: 'Ep 1', kind: 'book', streamable: true, pageCount: 8 }
    const navNode = { id: 'n1', title: 'All series', kind: 'navigation', streamable: false, href: 'https://k.test/opds/v1.2/series' }

    assert.equal(
      isLikelyMixedBookFeed('https://k.test/opds/v1.2/books/latest', 'Latest books', [streamBook]),
      true,
      'Latest books feed must be flagged as mixed book feed'
    )
    assert.equal(
      isLikelyMixedBookFeed('https://k.test/opds/v1.2/catalog', 'Root', [navNode, streamBook]),
      true,
      'Mixed navigation + book entries must be flagged'
    )
    assert.equal(
      isLikelyMixedBookFeed('https://k.test/opds/v1.2/series/123', 'Pepper & Carrot', [streamBook]),
      false,
      'Single series feed must not trigger mixed-feed warning'
    )
  } finally {
    await server.close()
  }

  const readRel = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  const desktopModal = readRel('src/renderer/src/components/OpdsBrowserModal.tsx')
  const mobileSheet = readRel('src/mobile/components/MobileOpdsBrowserSheet.tsx')
  const mobileSelect = readRel('src/mobile/components/MobileSelect.tsx')
  const mainActivityKt = readRel('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt')
  const app = readRel('src/renderer/src/App.tsx')
  const mobileApp = readRel('src/mobile/MobileApp.tsx')

  assert.ok(desktopModal.includes('onManageCache') && desktopModal.includes('按话缓存') && desktopModal.includes('isMixedBookFeed') && desktopModal.includes('重试'), 'desktop OPDS modal exposes cache management, mixed feed hint, and retry')
  assert.ok(app.includes('opdsBrowserOpen') && app.includes('onManageCache={(doc) =>'), 'App threads cache shortcut and modal shortcut guard')
  assert.ok(!mobileSheet.includes('<select') && mobileSheet.includes('MobileSelect') && mobileSelect.includes('disabled = false'), 'mobile OPDS sheet replaces native select with themed MobileSelect')
  assert.ok(mobileSheet.includes('registerMobileBackHandler') && mobileSheet.includes('onManageCache') && mobileSheet.includes('isMixedBookFeed') && mobileSheet.includes('重试'), 'mobile OPDS sheet registers hardware back handler, cache shortcut, mixed hint, and retry')
  assert.ok(mobileApp.includes('setComicCacheSheetDoc({ id: doc.id, title: doc.title })'), 'MobileApp wires cache management from OPDS browser')
  assert.ok(mainActivityKt.includes('inAuthScope') && mainActivityKt.includes('inLibraryId'), 'Android handleSaveRemoteComic preserves and merges OPDS scope bindings')
})

test('OPDS bookshelf folder cards: filtering, host formatting, add-mode entry, and card actions on Desktop & Mobile', async () => {
  const server = await createModuleLoader()
  try {
    const { filterVisibleOpdsLibraries, formatOpdsLibraryHost } = await server.ssrLoadModule('/src/renderer/src/engine/shelfFolders.ts')
    const libs = [
      { id: 'lib-1', name: '自建 Komga', catalogUrl: 'https://comics.example.com/opds/v1.2/catalog', configuredAuthKeys: ['username'], createdAt: 1, updatedAt: 1 },
      { id: 'lib-2', name: '演示站', catalogUrl: 'https://demo.komga.org:8443/opds/v1.2/catalog', configuredAuthKeys: [], createdAt: 2, updatedAt: 2 }
    ]

    assert.equal(formatOpdsLibraryHost('https://demo.komga.org:8443/opds/v1.2/catalog'), 'demo.komga.org:8443')
    assert.equal(formatOpdsLibraryHost('not-a-url'), 'not-a-url')

    assert.deepEqual(
      filterVisibleOpdsLibraries({ libraries: libs, inAllView: true, activeGroupId: null, format: 'all', query: '' }).map((l) => l.id),
      ['lib-1', 'lib-2']
    )
    assert.deepEqual(
      filterVisibleOpdsLibraries({ libraries: libs, inAllView: true, activeGroupId: null, format: 'comic', query: '' }).map((l) => l.id),
      ['lib-1', 'lib-2']
    )
    assert.deepEqual(
      filterVisibleOpdsLibraries({ libraries: libs, inAllView: true, activeGroupId: null, format: 'pdf', query: '' }),
      []
    )
    assert.deepEqual(
      filterVisibleOpdsLibraries({ libraries: libs, inAllView: false, activeGroupId: null, format: 'all', query: '' }),
      []
    )
    assert.deepEqual(
      filterVisibleOpdsLibraries({ libraries: libs, inAllView: true, activeGroupId: 'grp-1', format: 'all', query: '' }),
      []
    )
    assert.deepEqual(
      filterVisibleOpdsLibraries({ libraries: libs, inAllView: true, activeGroupId: null, format: 'all', query: 'komga' }).map((l) => l.id),
      ['lib-1', 'lib-2']
    )
    assert.deepEqual(
      filterVisibleOpdsLibraries({ libraries: libs, inAllView: true, activeGroupId: null, format: 'all', query: 'demo.komga' }).map((l) => l.id),
      ['lib-2']
    )
  } finally {
    await server.close()
  }

  const readRel = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  const bookshelf = readRel('src/renderer/src/components/Bookshelf.tsx')
  const desktopModal = readRel('src/renderer/src/components/OpdsBrowserModal.tsx')
  const app = readRel('src/renderer/src/App.tsx')
  const mobileBookshelf = readRel('src/mobile/components/MobileBookshelf.tsx')
  const mobileSheet = readRel('src/mobile/components/MobileOpdsBrowserSheet.tsx')
  const mobileApp = readRel('src/mobile/MobileApp.tsx')

  assert.ok(bookshelf.includes('OpdsFolderCard') && bookshelf.includes('visibleOpdsLibraries.map'), 'Desktop Bookshelf renders OPDS folder cards')
  const opdsCardMatch = bookshelf.match(/function OpdsFolderCard[\s\S]*?^export function Bookshelf/m)
  assert.ok(opdsCardMatch && !opdsCardMatch[0].includes('data-drop-folder-id'), 'Desktop OpdsFolderCard does not accept local document drops')
  assert.ok(desktopModal.includes("initialMode = 'browse'") && desktopModal.includes('initialLibraryId') && desktopModal.includes('onLibrariesChanged'), 'Desktop modal supports add/edit/browse modes and reports library changes')
  assert.ok(app.includes('onOpenOpdsLibrary') && app.includes('onEditOpdsLibrary') && app.includes('onDeleteOpdsLibrary') && app.includes('opdsLibraries={opdsLibraries}'), 'App wires OPDS folder card actions and shelf list')

  assert.ok(mobileBookshelf.includes('MobileOpdsFolderCard') && mobileBookshelf.includes('visibleOpdsLibraries.map'), 'MobileBookshelf renders OPDS folder cards')
  const mobileOpdsCardMatch = mobileBookshelf.match(/function MobileOpdsFolderCard[\s\S]*?^const MobileBookCard/m)
  assert.ok(mobileOpdsCardMatch && !mobileOpdsCardMatch[0].includes('data-drop-folder-id'), 'MobileOpdsFolderCard does not accept local document drops')
  assert.ok(mobileSheet.includes("initialMode = 'browse'") && mobileSheet.includes('initialLibraryId') && mobileSheet.includes('onLibrariesChanged'), 'Mobile sheet supports add/edit/browse modes and reports library changes')
  assert.ok(mobileApp.includes('onOpenOpdsLibrary') && mobileApp.includes('onEditOpdsLibrary') && mobileApp.includes('onDeleteOpdsLibrary') && mobileApp.includes('opdsLibraries={opdsLibraries}'), 'MobileApp wires OPDS folder card actions and shelf list')
})

test('JSON/JS custom rule compilers, store & service discovery/search/preview, and UI wiring', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-native-comic-src-'))
  const filesDir = path.join(root, 'files')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  const pluginsDir = path.join(root, 'plugins')
  for (const d of [filesDir, capturesDir, exportsDir, pluginsDir]) fs.mkdirSync(d, { recursive: true })

  let siteSrv
  let db
  try {
    const { compileCustomComicSource, parseComicSourceImportText, validateCustomComicSourceInput } =
      await server.ssrLoadModule('/src/shared/comics/customSourceCompiler.ts')
    const { listComicSourceSummaries } = await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')

    // 1. No third-party discovery catalog ships built in; discover views keep the empty-state and source-removal guards
    const { BUILTIN_COMIC_SOURCES } = await server.ssrLoadModule('/src/shared/comics/builtinSources.ts')
    assert.deepEqual(BUILTIN_COMIC_SOURCES.map((s) => s.id), ['builtin:comic-feed', 'builtin:opds-pse', 'builtin:suwayomi'])
    assert.equal(listComicSourceSummaries([], []).filter((s) => s.supportsSearch || s.browseTabs?.length).length, 0)
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'src/shared/comics/mangadexSource.ts')), false)
    const discoverViews = ['src/renderer/src/components/ComicDiscoverView.tsx', 'src/mobile/components/MobileComicDiscoverView.tsx']
    for (const rel of [...discoverViews, 'src/mobile/comics/androidComicService.ts']) {
      assert.doesNotMatch(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'), /MangaDex|api\.mangadex\.org/, `${rel} must not reference MangaDex`)
    }
    for (const rel of discoverViews) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
      for (const needle of ['未配置漫画源', '暂无已启用的漫画源', 'sourcesLoaded', 'hasDiscoverSources', '!discoverSources.some((s) => s.id === selectedSourceId)']) {
        assert.ok(src.includes(needle), `${rel} must include ${needle}`)
      }
    }

    // 2. JSON/JS custom rule validation, import envelope, and compilation
    assert.throws(() => validateCustomComicSourceInput({ name: 'bad', kind: 'json', urlPatterns: ['[bad'], jsonRule: { baseUrl: 'https://x.test', chapterListSelector: 'a', pageImageSelector: 'img' } }), /正则无效/)

    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    siteSrv = await startHttpServer((req, res) => {
      if (req.url === '/repo.json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            name: 'Demo Repo',
            sources: [
              {
                id: 'custom:demo-json',
                name: '演示站点 JSON',
                kind: 'json',
                urlPatterns: [`^${siteSrv.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/comic/`],
                jsonRule: {
                  baseUrl: siteSrv.origin,
                  searchUrl: `${siteSrv.origin}/search?q={query}&page={page}`,
                  browseTabs: [{ id: 'hot', label: '热门', url: `${siteSrv.origin}/hot?page={page}` }],
                  listSelector: '.card',
                  itemTitleSelector: '.t',
                  itemUrlSelector: 'a',
                  itemCoverSelector: 'img',
                  nextPageSelector: '.next',
                  seriesTitleSelector: 'h1',
                  seriesAuthorSelector: '.author',
                  chapterListSelector: '.ch a',
                  reverseChapters: true,
                  pageImageSelector: '.reader img',
                  pageImageAttr: 'data-src'
                }
              },
              {
                id: 'custom:bad-item',
                name: 'Bad Rule',
                kind: 'json',
                urlPatterns: []
              }
            ]
          })
        )
        return
      }
      if (req.url?.startsWith('/hot') || req.url?.startsWith('/search')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<html><body>
          <div class="card"><a href="/comic/one"><span class="t">第一部测试漫画</span></a><img src="/cover.png"/></div>
          <a class="next" href="?page=2">下一页</a>
        </body></html>`)
        return
      }
      if (req.url === '/comic/one') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<html><body>
          <h1>第一部测试漫画</h1><span class="author">作者甲</span>
          <div class="ch"><a href="/read/2">第 2 话</a><a href="/read/1">第 1 话</a></div>
        </body></html>`)
        return
      }
      if (req.url === '/read/1') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<html><body><div class="reader"><img data-src="/p1.png"/></div></body></html>')
        return
      }
      if (req.url === '/cover.png' || req.url === '/p1.png') {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(pngBytes)
        return
      }
      res.writeHead(404)
      res.end('not found')
    })

    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')
    const { CustomComicSourceStore } = await server.ssrLoadModule('/src/main/customComicSourceStore.ts')

    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const pluginManager = new PluginManager(
      pluginsDir,
      { getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' }) },
      {}
    )
    const customStore = new CustomComicSourceStore(pluginsDir)
    const service = new ComicRemoteService({
      db,
      paths,
      authStore: new ComicAuthStore(pluginsDir),
      customSourceStore: customStore,
      pluginManager,
      comicCache: new ComicManifestCache(8),
      checkHostSafety: async (u) => u.origin === siteSrv.origin,
      createConnection: () => async () => ({})
    })

    const importRes = await service.importCustomComicSourcesFromUrl(`${siteSrv.origin}/repo.json`)
    assert.equal(importRes.imported.length, 1)
    assert.equal(importRes.skipped.length, 1)

    const summaries = listComicSourceSummaries([], customStore.list())
    assert.ok(!summaries.some((s) => s.id === 'builtin:mangadex'))
    assert.ok(summaries.some((s) => s.id === 'custom:demo-json' && s.supportsSearch && s.customKind === 'json'))

    // JS custom source with search + sandbox isolation
    const jsSaved = service.saveCustomComicSource({
      id: 'custom:demo-js',
      name: 'JS 源',
      kind: 'js',
      urlPatterns: [`^${siteSrv.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/js/`],
      supportsSearch: true,
      browseTabs: [{ id: 'all', label: '全部' }],
      adapterCode: `
        module.exports = {
          async browse(tabId, page) { return { items: [{ title: 'JS漫', url: '${siteSrv.origin}/js/1' }], page, hasNextPage: false } },
          async search(q, page) { return { items: [{ title: 'JS:' + q, url: '${siteSrv.origin}/js/1' }], page, hasNextPage: false } },
          async fetchSeries() { return { title: 'JS漫', chapters: [{ title: '第1话', pages: [{ url: '${siteSrv.origin}/p1.png' }] }] } },
          async fetchChapterPages() { return [{ url: '${siteSrv.origin}/p1.png' }] }
        }
      `
    })
    assert.equal(jsSaved.kind, 'js')
    const compiledJs = compileCustomComicSource(jsSaved)
    assert.equal(compiledJs.supportsSearch, true)

    // Browse, search (aggregate with broken source), preview, thumbnail, import, toggle & delete
    const browsePage = await service.browseComicSource('custom:demo-json', 'hot', 1)
    assert.equal(browsePage.items[0].title, '第一部测试漫画')
    assert.equal(browsePage.hasNextPage, true)

    const searchRes = await service.searchComicSources('测试', 'custom:demo-json', 1)
    assert.equal(searchRes.pages[0].items[0].title, '第一部测试漫画')

    const thumbDataUrl = await service.fetchComicSourceThumbnail('custom:demo-json', `${siteSrv.origin}/cover.png`)
    assert.ok(thumbDataUrl?.startsWith('data:image/png;base64,'))

    const preview = await service.previewComicSeries(`${siteSrv.origin}/comic/one`, 'custom:demo-json')
    assert.equal(preview.title, '第一部测试漫画')
    assert.equal(preview.author, '作者甲')
    assert.deepEqual(
      preview.chapters.map((c) => c.title),
      ['第 1 话', '第 2 话'],
      'reverseChapters reverses chapter order cleanly'
    )

    const importedComic = await service.importComicUrl(`${siteSrv.origin}/comic/one`, 'custom:demo-json', {
      coverUrl: `${siteSrv.origin}/cover.png`
    })
    assert.equal(importedComic.doc.title, '第一部测试漫画')
    assert.ok(importedComic.doc.coverId, 'imported comic persists shelf coverId')

    // Cover fallback via options.coverDataUrl (WebP) and dedup backfill when previous doc lacked a cover
    const jsImportedNoCover = await service.importComicUrl(`${siteSrv.origin}/js/1`, 'custom:demo-js')
    assert.equal(jsImportedNoCover.doc.coverId, null, 'sanity: JS mock returned no cover initially')
    const sampleWebp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.from([0x18, 0x00, 0x00, 0x00]),
      Buffer.from('WEBPVP8 '),
      Buffer.alloc(16, 0x2a)
    ])
    const sampleWebpDataUrl = `data:image/webp;base64,${sampleWebp.toString('base64')}`
    const jsBackfilled = await service.importComicUrl(`${siteSrv.origin}/js/1`, 'custom:demo-js', {
      coverDataUrl: sampleWebpDataUrl
    })
    assert.ok(jsBackfilled.doc.coverId, 're-importing existing comic backfills missing shelf cover from coverDataUrl')
    const storedBytes = db.readDocumentCover(jsBackfilled.doc.id, jsBackfilled.doc.coverId)
    assert.ok(storedBytes && Buffer.from(storedBytes).slice(8, 12).toString('ascii') === 'WEBP', 'WebP fallback cover bytes persist cleanly')

    const toggled = service.toggleCustomComicSource('custom:demo-json', false)
    assert.equal(toggled.enabled, false)
    service.deleteCustomComicSource('custom:demo-json')
    assert.equal(service.listCustomComicSources().some((s) => s.id === 'custom:demo-json'), false)

    const parsedEnvelope = parseComicSourceImportText(JSON.stringify({ name: 'k', kind: 'json', urlPatterns: ['^https://k.test/'], jsonRule: { baseUrl: 'https://k.test', chapterListSelector: 'a', pageImageSelector: 'img' } }))
    assert.equal(parsedEnvelope.valid.length, 1)
  } finally {
    if (siteSrv) await siteSrv.close()
    db?.close()
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }

  // 3. Desktop & Android UI, IPC, Preload, NativeBridge & Contrast checks
  const readRel = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  const bookshelf = readRel('src/renderer/src/components/Bookshelf.tsx')
  const desktopView = readRel('src/renderer/src/components/ComicDiscoverView.tsx')
  const mobileApp = readRel('src/mobile/MobileApp.tsx')
  const mobileView = readRel('src/mobile/components/MobileComicDiscoverView.tsx')
  const ipc = readRel('src/main/ipc.ts')
  const preload = readRel('src/preload/index.ts')
  const bridge = readRel('src/mobile/nativeBridge.ts')
  const desktopCss = readRel('src/renderer/src/styles/comic.css')
  const mobileCss = readRel('src/mobile/styles/mobile.css')

  assert.ok(bookshelf.includes("id: 'discover', label: '漫画源'") && bookshelf.includes('<ComicDiscoverView'), 'Desktop Bookshelf exposes native discover view')
  const desktopManagerSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/renderer/src/components/ComicSourceManagerModal.tsx'), 'utf8')
  assert.ok(!desktopView.includes('<select') && desktopView.includes('SelectMenu') && desktopManagerSrc.includes('SAMPLE_JSON_COMIC_SOURCE_TEMPLATE'), 'Desktop source center uses SelectMenu, and the manager owns the template helper')
  assert.ok(desktopManagerSrc.includes('segmented-control') && desktopManagerSrc.includes('mb-switch') && desktopView.includes('comic-discover-manage-btn'), 'Desktop source manager keeps MoonBeam segmented controls and switch; the header keeps the manage button')
  assert.ok(!desktopView.includes('（聚合搜索）') && !desktopView.includes('（内置）') && !desktopView.includes('（在线看）'), 'Desktop ComicDiscoverView avoids verbose parenthetical labels')
  assert.ok(mobileApp.includes("'shelf' | 'discover' | 'calendar' | 'settings'") && mobileApp.includes('<MobileComicDiscoverView'), 'MobileApp adds discover tab and view')
  assert.ok(!mobileView.includes('<select') && mobileView.includes('MobileSelect') && mobileView.includes('registerMobileBackHandler'), 'MobileComicDiscoverView uses MobileSelect and hardware back handler')
  const mobileManagerSheet = fs.readFileSync(path.join(REPO_ROOT, 'src/mobile/components/MobileComicSourceManagerSheet.tsx'), 'utf8')
  assert.ok(mobileManagerSheet.includes('m-segmented') && mobileManagerSheet.includes('m-switch') && mobileView.includes('m-discover-manage-btn'), 'MobileComicDiscoverView keeps mobile segmented controls in the manager sheet and the manage button in the header')
  assert.ok(!mobileView.includes('（聚合搜索）') && !mobileView.includes('（内置）'), 'MobileComicDiscoverView avoids verbose parenthetical labels')

  const topBar = readRel('src/renderer/src/components/TopBar.tsx')
  const mobileReader = readRel('src/mobile/components/MobileReader.tsx')
  const opdsModal = readRel('src/renderer/src/components/OpdsBrowserModal.tsx')
  const mobileOpdsSheet = readRel('src/mobile/components/MobileOpdsBrowserSheet.tsx')
  assert.ok(!topBar.includes('日漫 RTL') && !topBar.includes('日漫右起左翻') && !topBar.includes('左起右翻'), 'Desktop TopBar uses concise RTL/LTR labels')
  assert.ok(!mobileReader.includes('日漫 RTL') && !mobileReader.includes('从左往右 LTR') && />\s*RTL\s*</.test(mobileReader) && />\s*LTR\s*</.test(mobileReader), 'MobileReader uses concise RTL/LTR labels')
  assert.match(mobileCss, /\.m-discover-source-row\s*\{[^}]*margin-bottom:\s*10px/, 'Mobile discover source picker separates from search input')
  assert.ok(desktopView.includes('comic-loading-bar') && desktopView.includes('coverDataUrl'), 'Desktop discover shows loading bar and passes coverDataUrl')
  assert.ok(mobileView.includes('m-comic-loading-bar') && mobileView.includes('coverDataUrl'), 'Mobile discover shows loading bar and passes coverDataUrl')
  assert.ok(opdsModal.includes('comic-loading-bar') && opdsModal.includes('coverDataUrl'), 'Desktop OPDS shows loading bar and passes coverDataUrl')
  assert.ok(mobileOpdsSheet.includes('m-comic-loading-bar') && mobileOpdsSheet.includes('coverDataUrl'), 'Mobile OPDS shows loading bar and passes coverDataUrl')

  for (const ch of [
    'comic:list-custom-sources',
    'comic:save-custom-source',
    'comic:toggle-custom-source',
    'comic:delete-custom-source',
    'comic:import-custom-sources-url',
    'comic:import-custom-sources-json',
    'comic:browse-source',
    'comic:search-sources',
    'comic:preview-series',
    'comic:fetch-source-thumbnail'
  ]) {
    assert.ok(ipc.includes(`'${ch}'`) && preload.includes(`'${ch}'`), `${ch} is registered in ipc and preload`)
  }
  for (const fn of [
    'listCustomComicSources',
    'saveCustomComicSource',
    'toggleCustomComicSource',
    'deleteCustomComicSource',
    'importCustomComicSourcesFromUrl',
    'importCustomComicSourcesFromJson',
    'browseComicSource',
    'searchComicSources',
    'previewComicSeries',
    'fetchComicSourceThumbnail'
  ]) {
    assert.ok(bridge.includes(`${fn}:`), `nativeBridge exposes ${fn}`)
  }

  for (const [css, clsList] of [
    [desktopCss, ['comic-discover-partial-pill', 'comic-discover-tab', 'comic-discover-title']],
    [mobileCss, ['m-discover-title', 'm-discover-chapter-row']]
  ]) {
    for (const cls of clsList) {
      const m = css.match(new RegExp(`\\.${cls}(?![\\w-])[^{]*\\{([^{}]*)\\}`))
      assert.ok(m, `.${cls} exists in CSS`)
      if (cls !== 'comic-discover-tab') {
        assert.ok(!/color:\s*var\(--accent-text/.test(m[1]), `.${cls} avoids --accent-text on soft surface`)
      }
    }
  }
})

test('Mobile capture hint wraps inside its capsule, and incompatible third-party source indexes surface clear errors on Desktop and Mobile', async () => {
  const readRel = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  const mobileCss = readRel('src/mobile/styles/mobile.css')
  const comicReader = readRel('src/mobile/components/MobileComicReader.tsx')
  const mobileReader = readRel('src/mobile/components/MobileReader.tsx')

  const hintRule = mobileCss.match(/\.m-capture-hint \{([^}]*)\}/)
  assert.ok(hintRule, '.m-capture-hint rule must exist')
  assert.ok(!hintRule[1].includes('white-space: nowrap'), 'capture hint must not force nowrap')
  assert.match(hintRule[1], /flex-wrap:\s*wrap/)
  assert.match(hintRule[1], /box-sizing:\s*border-box/)
  assert.match(hintRule[1], /width:\s*max-content/)
  assert.match(mobileCss, /\.m-capture-hint button \{\s*flex-shrink: 0;\s*white-space: nowrap;\s*\}/)
  assert.match(mobileCss, /\.m-capture-hint-text \{[^}]*overflow-wrap:\s*anywhere/)
  for (const [name, src] of [
    ['MobileComicReader.tsx', comicReader],
    ['MobileReader.tsx', mobileReader]
  ]) {
    assert.ok(src.includes('className="m-capture-hint-text"'), `${name} marks the hint text span`)
    assert.ok(src.includes('className="m-capture-hint-actions"'), `${name} groups the hint buttons`)
    assert.ok(src.includes('松手可微调') && src.includes('拖动边角或框内微调选区'), `${name} uses the concise capture hint copy`)
  }

  const server = await createModuleLoader()
  try {
    const { parseComicSourceImportText } = await server.ssrLoadModule('/src/shared/comics/customSourceCompiler.ts')
    const venera = parseComicSourceImportText(
      JSON.stringify([{ name: 'Venera Source', fileName: 'venera-source.js', key: 'venera-source', version: '1.0.0' }]),
      'https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/index.json'
    )
    assert.equal(venera.valid.length, 0)
    assert.equal(venera.skipped.length, 1)
    assert.match(venera.skipped[0].reason, /Venera 图源索引格式/)
    assert.match(venera.skipped[0].reason, /Suwayomi \+ OPDS/)

    const mihon = parseComicSourceImportText(JSON.stringify([{ name: 'Mihon Ext', apk: 'mihon-ext.apk', pkg: 'eu.example.mihon' }]))
    assert.equal(mihon.valid.length, 0)
    assert.equal(mihon.skipped.length, 1)
    assert.match(mihon.skipped[0].reason, /Mihon \/ Tachiyomi 扩展索引/)
  } finally {
    await server.close()
  }

  for (const rel of ['src/renderer/src/components/ComicSourceManagerModal.tsx', 'src/mobile/components/MobileComicSourceManagerSheet.tsx']) {
    const src = readRel(rel)
    assert.match(
      src,
      /async function importSubscription\(\)[\s\S]*?if \(res\.imported\.length === 0 && res\.updated\.length === 0\) \{[\s\S]*?res\.skipped\[0\]\.reason/,
      `${rel} must surface skipped subscription reasons instead of reporting a silent 0 import`
    )
    assert.ok(src.includes('订阅链接中未包含任何有效图源'), `${rel} reports an empty subscription`)
  }
})

test('fetchSafeHttpResponse sends POST bodies, gates custom headers, and follows 301/303/307/308 method rules without leaking cross-origin headers', async () => {
  const server = await createDesktopModuleLoader(false)
  const readRequestBody = async (req) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    return Buffer.concat(chunks).toString('utf8')
  }
  const seen = []
  const srvB = await startHttpServer(async (req, res) => {
    seen.push({ srv: 'B', method: req.method, url: req.url, headers: { ...req.headers }, body: await readRequestBody(req) })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  const srvA = await startHttpServer(async (req, res) => {
    seen.push({ srv: 'A', method: req.method, url: req.url, headers: { ...req.headers }, body: await readRequestBody(req) })
    const redirects = {
      '/post-303': 303,
      '/post-307': 307,
      '/post-308': 308,
      '/post-301': 301,
      '/cross-post': 307
    }
    const target = {
      '/post-303': '/after-303',
      '/post-307': '/after-307',
      '/post-308': '/after-308',
      '/post-301': '/after-301',
      '/cross-post': `${srvB.origin}/sink`
    }
    if (redirects[req.url]) {
      res.writeHead(redirects[req.url], { location: target[req.url] })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })

  try {
    const { fetchSafeHttpResponse } = await server.ssrLoadModule('/src/main/sites/siteConnection.ts')
    const allowedOrigins = new Set([srvA.origin, srvB.origin])
    const testHostSafety = async (url) => allowedOrigins.has(url.origin)
    const testConn = (root) => async (url) => {
      if (!allowedOrigins.has(url.origin) || url.origin !== root.origin) throw new Error('blocked')
      return {}
    }
    const body = '{"query":"{ aboutServer { version } }"}'
    const lastSeen = () => seen[seen.length - 1]

    await fetchSafeHttpResponse({
      url: `${srvA.origin}/gql`,
      method: 'POST',
      body,
      headers: { 'X-Custom': 'blocked-without-flag', 'Content-Type': 'text/plain' },
      checkHostSafety: testHostSafety,
      createConnection: testConn
    })
    assert.equal(lastSeen().method, 'POST')
    assert.equal(lastSeen().body, body)
    assert.equal(lastSeen().headers['content-type'], 'text/plain')
    assert.equal(lastSeen().headers['content-length'], String(Buffer.byteLength(body)))
    assert.equal(lastSeen().headers['x-custom'], undefined)

    await fetchSafeHttpResponse({
      url: `${srvA.origin}/gql`,
      method: 'POST',
      body,
      allowCustomHeaders: true,
      headers: { 'X-Trace': 'abc', Via: 'evil-proxy', Host: 'evil.test', 'X-Bad Name': 'x' },
      checkHostSafety: testHostSafety,
      createConnection: testConn
    })
    assert.equal(lastSeen().headers['x-trace'], 'abc')
    assert.equal(lastSeen().headers.via, undefined)
    assert.equal(lastSeen().headers.host, `127.0.0.1:${new URL(srvA.origin).port}`)
    assert.equal(lastSeen().headers['content-type'], 'application/json')

    for (const [path, status] of [['/post-303', 303], ['/post-301', 301]]) {
      seen.length = 0
      await fetchSafeHttpResponse({ url: `${srvA.origin}${path}`, method: 'POST', body, headers: { 'Content-Type': 'application/json' }, checkHostSafety: testHostSafety, createConnection: testConn })
      assert.equal(seen.length, 2, `${status} redirect is followed`)
      assert.equal(seen[1].method, 'GET', `${status} switches POST to GET`)
      assert.equal(seen[1].body, '')
      assert.equal(seen[1].headers['content-type'], undefined)
    }

    for (const path of ['/post-307', '/post-308']) {
      seen.length = 0
      await fetchSafeHttpResponse({ url: `${srvA.origin}${path}`, method: 'POST', body, checkHostSafety: testHostSafety, createConnection: testConn })
      assert.equal(seen[1].method, 'POST', `${path} keeps POST`)
      assert.equal(seen[1].body, body)
    }

    seen.length = 0
    await fetchSafeHttpResponse({
      url: `${srvA.origin}/cross-post`,
      method: 'POST',
      body,
      allowCustomHeaders: true,
      headers: {
        Authorization: 'Bearer secret-token',
        'X-Api-Trace': 'trace-1',
        'Content-Type': 'application/json',
        Referer: `${srvA.origin}/chapter/1`
      },
      checkHostSafety: testHostSafety,
      createConnection: testConn
    })
    const crossHop = seen.find((entry) => entry.srv === 'B')
    assert.equal(crossHop.method, 'POST')
    assert.equal(crossHop.body, body)
    assert.equal(crossHop.headers.authorization, undefined)
    assert.equal(crossHop.headers['x-api-trace'], undefined)
    assert.equal(crossHop.headers['content-type'], 'application/json')
    assert.equal(crossHop.headers.referer, `${srvA.origin}/chapter/1`)
  } finally {
    await server.close()
    await srvA.close()
    await srvB.close()
  }
})

test('Suwayomi URL, custom header, error, and import-kind helpers stay pure and safe', async () => {
  const server = await createDesktopModuleLoader(false)
  try {
    const client = await server.ssrLoadModule('/src/shared/comics/suwayomiClient.ts')
    const headers = await server.ssrLoadModule('/src/shared/comics/customHeaders.ts')

    assert.equal(client.getSuwayomiServerAuthScopeId(' abc '), 'suwayomi-srv:abc')
    assert.equal(client.normalizeSuwayomiServerUrl('http://localhost:4567/'), 'http://localhost:4567')
    assert.equal(client.normalizeSuwayomiServerUrl('http://localhost:4567/api/graphql'), 'http://localhost:4567')
    assert.equal(client.normalizeSuwayomiServerUrl('https://example.com/suwayomi/api/opds/v1.2/catalog'), 'https://example.com/suwayomi')
    assert.equal(client.normalizeSuwayomiServerUrl('https://example.com/suwayomi/'), 'https://example.com/suwayomi')
    assert.throws(() => client.normalizeSuwayomiServerUrl('ftp://example.com'), /http/)
    assert.throws(() => client.normalizeSuwayomiServerUrl('https://user:pw@example.com'), /账号信息/)
    assert.equal(client.buildSuwayomiGraphqlUrl('http://localhost:4567'), 'http://localhost:4567/api/graphql')
    assert.equal(client.buildSuwayomiMangaUrl('http://localhost:4567/base', 42), 'http://localhost:4567/base/manga/42')
    assert.deepEqual(client.parseSuwayomiMangaUrl('http://localhost:4567/base/manga/42?x=1'), { serverUrl: 'http://localhost:4567/base', mangaId: '42' })
    assert.deepEqual(client.parseSuwayomiMangaUrl('http://localhost:4567/manga/7'), { serverUrl: 'http://localhost:4567', mangaId: '7' })
    assert.equal(client.parseSuwayomiMangaUrl('http://localhost:4567/manga/0'), null)
    assert.equal(client.parseSuwayomiMangaUrl('http://localhost:4567/manga/abc'), null)

    assert.deepEqual(headers.parseCustomHeadersText('X-Trace: abc\n\nX-Other:  two  '), { 'X-Trace': 'abc', 'X-Other': 'two' })
    assert.throws(() => headers.parseCustomHeadersText('no-colon-line'), /Key: Value/)
    assert.throws(() => headers.parseCustomHeadersText('Host: evil.test'), /禁止/)
    assert.equal(headers.formatCustomHeadersText({ 'X-A': '1', 'X-B': '2' }), 'X-A: 1\nX-B: 2')

    assert.equal(
      client.formatSuwayomiGraphqlError([{ message: 'Exception while fetching data (/manga) : java.lang.IllegalStateException: boom\n\tat eu.example.X(X.kt:1)' }]),
      'boom'
    )
    assert.equal(client.formatSuwayomiGraphqlError([]), 'Suwayomi 返回未知错误')

    assert.equal(client.detectUrlImportKind('http://localhost:4567/manga/3'), 'comic')
    assert.equal(client.detectUrlImportKind('https://example.com/opds/v1.2/catalog'), 'comic')
    assert.equal(client.detectUrlImportKind('https://example.com/feed.json'), 'comic')
    assert.equal(client.detectUrlImportKind('https://example.com/comic/one', [{ urlPatterns: ['example\\.com/comic/'] }]), 'comic')
    assert.equal(client.detectUrlImportKind('https://example.com/comic/one', [{ urlPatterns: ['example\\.com/comic/'], enabled: false }]), 'site')
    assert.equal(client.detectUrlImportKind('https://docs.example.com/guide'), 'site')

    const sorted = client.sortSuwayomiChapters([
      { id: 1, chapterNumber: 2, sourceOrder: 1 },
      { id: 2, chapterNumber: 1, sourceOrder: 2 },
      { id: 3, chapterNumber: -1, sourceOrder: 5 },
      { id: 4, chapterNumber: -1, sourceOrder: 9 }
    ])
    assert.deepEqual(sorted.map((ch) => ch.id), [2, 1, 4, 3])
    assert.equal(client.suwayomiSource.match('http://localhost:4567/manga/9', null), true)
    assert.equal(client.suwayomiSource.match('https://example.com/comic/9', null), false)
  } finally {
    await server.close()
  }
})

test('Suwayomi GraphQL flows stream chapters lazily, refresh UI_LOGIN tokens, forward custom headers, and never queue server downloads', async () => {
  const server = await createDesktopModuleLoader(false)
  try {
    const { createComicSourceContext } = await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')
    const { nodeSitePlatform } = await server.ssrLoadModule('/src/main/sites/nodeSitePlatform.ts')
    const client = await server.ssrLoadModule('/src/shared/comics/suwayomiClient.ts')
    const base = 'http://suwayomi.test:4567'
    const requests = []
    let loginCount = 0
    let acceptedToken = 'none'
    let auth = {}

    const mockHttp = {
      async request(req) {
        const parsed = JSON.parse(req.body ?? '{}')
        requests.push({ url: req.url, headers: { ...req.headers }, query: parsed.query, variables: parsed.variables ?? {} })
        const reply = (data, status = 200) => ({ status, url: req.url, headers: {}, bodyText: JSON.stringify(data) })
        const bearer = req.headers.Authorization?.startsWith('Bearer ') ? req.headers.Authorization : null
        if (parsed.query.includes('login(')) {
          loginCount += 1
          acceptedToken = `token-${loginCount}`
          return reply({ data: { login: { accessToken: acceptedToken, refreshToken: 'r' } } })
        }
        if (bearer && bearer !== `Bearer ${acceptedToken}`) return { status: 401, url: req.url, headers: {}, bodyText: '' }
        if (parsed.query.includes('aboutServer')) {
          return reply({ data: { aboutServer: { version: '2.0.0', buildType: 'Stable' }, sources: { totalCount: 3 } } })
        }
        if (parsed.query.includes('sources {')) {
          return reply({
            data: {
              sources: {
                nodes: [
                  { id: '0', name: 'Local source', displayName: 'Local', lang: 'en', supportsLatest: false, iconUrl: null },
                  { id: '55', name: 'Bilibili', displayName: 'Bilibili', lang: 'zh', supportsLatest: true, iconUrl: null },
                  { id: '101', name: 'Mangakakalot', displayName: 'Mangakakalot', lang: 'en', supportsLatest: true, iconUrl: null }
                ]
              }
            }
          })
        }
        if (parsed.query.includes('fetchSourceManga')) {
          const input = parsed.variables.input
          if (input.source === '666') {
            return reply({ errors: [{ message: 'Exception while fetching data (/fetchSourceManga) : java.lang.RuntimeException: source down\n\tat x' }] })
          }
          const manga =
            input.type === 'SEARCH'
              ? [{ id: 13, title: `搜索结果 ${input.query}`, thumbnailUrl: '/api/v1/manga/13/thumbnail' }]
              : [{ id: input.type === 'LATEST' ? 12 : 11, title: '热门一', author: 'Author A', artist: null, thumbnailUrl: '/api/v1/manga/11/thumbnail' }]
          return reply({ data: { fetchSourceManga: { hasNextPage: input.type !== 'SEARCH', mangas: manga } } })
        }
        if (parsed.query.includes('fetchMangaAndChapters')) {
          return reply({
            data: {
              fetchMangaAndChapters: {
                manga: { id: 11, title: '热门一', author: 'Author A', artist: null, description: '简介', thumbnailUrl: '/api/v1/manga/11/thumbnail' },
                chapters: [
                  { id: 103, name: '第3话', chapterNumber: 3, sourceOrder: 3 },
                  { id: 101, name: '第1话', chapterNumber: 1, sourceOrder: 1 },
                  { id: 999, name: '特别篇', chapterNumber: -1, sourceOrder: 0 }
                ]
              }
            }
          })
        }
        if (parsed.query.includes('fetchChapterPages')) {
          return reply({ data: { fetchChapterPages: { pages: ['/api/v1/manga/11/chapter/1/page/0', '/api/v1/manga/11/chapter/1/page/1'] } } })
        }
        return reply({ errors: [{ message: 'unknown operation' }] }, 400)
      }
    }
    const ctx = createComicSourceContext({ platform: nodeSitePlatform, http: mockHttp, getAuth: () => auth })

    // UI_LOGIN: first call logs in; a stale token gets one automatic re-login and the new token is reported
    auth = { authMode: 'ui_login', username: 'u', password: 'p' }
    const seenTokens = []
    const info = await client.suwayomiGraphqlRequest(ctx, base, auth, 'query { aboutServer { version buildType } sources { totalCount } }', {}, (t) => seenTokens.push(t))
    assert.equal(info.aboutServer.version, '2.0.0')
    assert.deepEqual(seenTokens, ['token-1'])
    const stale = { authMode: 'ui_login', username: 'u', password: 'p', apiKey: 'token-stale' }
    const refreshed = await client.suwayomiGraphqlRequest(ctx, base, stale, 'query { aboutServer { version } sources { totalCount } }', {}, (t) => seenTokens.push(t))
    assert.equal(refreshed.aboutServer.version, '2.0.0')
    assert.deepEqual(seenTokens, ['token-1', 'token-2'])

    // Basic auth + custom headers: Basic credentials are sent, Host is never forwarded, X-Trace is
    auth = { authMode: 'basic', username: 'u', password: 'p', customHeadersJson: JSON.stringify({ 'X-Trace': 'abc', Host: 'evil.test' }) }
    requests.length = 0
    const sources = await client.fetchSuwayomiSources(ctx, base, auth)
    assert.deepEqual(sources.map((src) => src.id), ['101', '55'], 'Local source removed, sorted by language')
    assert.equal(requests[0].headers.Authorization, `Basic ${Buffer.from('u:p').toString('base64')}`)
    assert.equal(requests[0].headers['X-Trace'], 'abc')
    assert.equal(requests[0].headers.Host, undefined)

    auth = { authMode: 'basic', username: 'u', password: 'p' }
    const popular = await client.browseSuwayomiSource(ctx, base, auth, { sourceId: '101', sourceName: 'Mangakakalot' }, 'popular', 1)
    assert.equal(popular.items[0].url, `${base}/manga/11`)
    assert.equal(popular.items[0].coverUrl, `${base}/api/v1/manga/11/thumbnail`)
    assert.equal(popular.hasNextPage, true)
    assert.equal(requests.at(-1).variables.input.type, 'POPULAR')
    const latest = await client.browseSuwayomiSource(ctx, base, auth, { sourceId: '101', sourceName: 'Mangakakalot' }, 'latest', 1)
    assert.equal(latest.items[0].url, `${base}/manga/12`)
    assert.equal(requests.at(-1).variables.input.type, 'LATEST')

    const searched = await client.searchSuwayomiSources(
      [
        { sourceId: '101', sourceName: 'Mangakakalot' },
        { sourceId: '666', sourceName: 'Broken' },
        { sourceId: '55', sourceName: 'Bilibili' }
      ],
      (source) => client.searchSuwayomiSource(ctx, base, auth, source, '测试', 1)
    )
    assert.equal(searched.pages.length, 2, 'healthy sources still return results')
    assert.equal(searched.errors.length, 1)
    assert.equal(searched.errors[0].sourceId, '666')
    assert.equal(searched.errors[0].message, 'source down')

    // Adapter: lazy chapter list in reading order, page URLs resolved against the server
    const series = await client.suwayomiSource.fetchSeries(`${base}/manga/11`, ctx)
    assert.equal(series.title, '热门一')
    assert.equal(series.author, 'Author A')
    assert.deepEqual(series.chapters.map((ch) => ch.remoteId), ['101', '103', '999'])
    assert.equal(series.chapters[0].pages, undefined, 'pages are fetched lazily')
    const pages = await client.suwayomiSource.fetchChapterPages({ remoteId: '101', title: '第1话' }, `${base}/manga/11`, ctx)
    assert.deepEqual(pages.map((p) => p.url), [`${base}/api/v1/manga/11/chapter/1/page/0`, `${base}/api/v1/manga/11/chapter/1/page/1`])

    assert.equal(requests.filter((r) => /enqueue|downloadChapter/i.test(r.query ?? '')).length, 0, 'no server-side downloads are queued')
  } finally {
    await server.close()
  }
})

test('Suwayomi GraphQL null-data errors surface as ComicSourceError and builtin auth headers honour authMode isolation', async () => {
  const server = await createDesktopModuleLoader(false)
  try {
    const { createComicSourceContext } = await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')
    const { nodeSitePlatform } = await server.ssrLoadModule('/src/main/sites/nodeSitePlatform.ts')
    const client = await server.ssrLoadModule('/src/shared/comics/suwayomiClient.ts')
    const { buildAuthHeaders } = await server.ssrLoadModule('/src/shared/comics/builtinSources.ts')
    const base = 'http://suwayomi.test:4567'
    const ctx = createComicSourceContext({
      platform: nodeSitePlatform,
      http: {
        async request(req) {
          return { status: 200, url: req.url, headers: {}, bodyText: JSON.stringify({ data: { fetchSourceManga: null }, errors: [{ message: 'Exception while fetching data (/fetchSourceManga) : java.lang.RuntimeException: source down\n\tat x' }] }) }
        }
      },
      getAuth: () => ({})
    })
    await assert.rejects(
      () => client.browseSuwayomiSource(ctx, base, {}, { sourceId: '101', sourceName: 'A' }, 'popular', 1),
      (err) => err.code === 'ERR_NOT_SUPPORTED' && err.message === 'source down'
    )

    const creds = { username: 'admin', password: 'secret', apiKey: 'stale-token' }
    assert.equal(buildAuthHeaders({ ...creds, authMode: 'none' }).Authorization, undefined, 'none mode sends no Authorization')
    assert.equal(
      buildAuthHeaders({ username: 'admin', password: 'secret', authMode: 'ui_login' }).Authorization,
      undefined,
      'ui_login without a token never falls back to Basic'
    )
    assert.equal(
      buildAuthHeaders({ username: 'admin', password: 'secret', authMode: 'basic' }).Authorization,
      `Basic ${Buffer.from('admin:secret').toString('base64')}`
    )
    assert.equal(buildAuthHeaders({ apiKey: 'tok', authMode: 'ui_login' }).Authorization, 'Bearer tok')
    assert.equal(
      buildAuthHeaders({ authMode: 'none', xApiKey: 'x-key', customHeadersJson: JSON.stringify({ 'X-Trace': 'abc', Host: 'evil' }) })['X-API-Key'],
      'x-key',
      'none mode keeps X-API-Key'
    )
    const custom = buildAuthHeaders({ authMode: 'none', customHeadersJson: JSON.stringify({ 'X-Trace': 'abc', Host: 'evil' }) })
    assert.equal(custom['X-Trace'], 'abc')
    assert.equal(custom.Host, undefined)
  } finally {
    await server.close()
  }
})

test('Suwayomi desktop service: save/test/list/browse/search/thumbnail/preview/import auto-binding/lazy chapters/ui_login refresh/delete, against a local GraphQL server', async () => {
  const server = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-suwayomi-'))
  const filesDir = path.join(root, 'files')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  const pluginsDir = path.join(root, 'plugins')
  for (const d of [filesDir, capturesDir, exportsDir, pluginsDir]) fs.mkdirSync(d, { recursive: true })
  const readBody = async (req) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    return Buffer.concat(chunks).toString('utf8')
  }

  const graphRequests = []
  let acceptedAuthorization = null
  let loginCount = 0
  const srv = await startHttpServer(async (req, res) => {
    if (req.url === '/api/v1/manga/11/thumbnail' || req.url.startsWith('/api/v1/manga/11/chapter/1/page/')) {
      if (acceptedAuthorization && req.headers.authorization !== acceptedAuthorization) {
        res.writeHead(401)
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(TINY_PNG)
      return
    }
    if (req.url !== '/api/graphql' || req.method !== 'POST') {
      res.writeHead(404)
      res.end()
      return
    }
    const body = JSON.parse(await readBody(req))
    graphRequests.push({ authorization: req.headers.authorization, query: body.query, variables: body.variables ?? {} })
    const reply = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (body.query.includes('login(')) {
      loginCount += 1
      acceptedAuthorization = `Bearer token-${loginCount}`
      return reply(200, { data: { login: { accessToken: `token-${loginCount}`, refreshToken: 'r' } } })
    }
    if (acceptedAuthorization && req.headers.authorization !== acceptedAuthorization) {
      return reply(401, { errors: [{ message: 'unauthorized' }] })
    }
    if (body.query.includes('aboutServer')) {
      return reply(200, { data: { aboutServer: { version: '2.0.0', buildType: 'Stable' }, sources: { totalCount: 4 } } })
    }
    if (body.query.includes('sources {')) {
      return reply(200, {
        data: {
          sources: {
            nodes: [
              { id: '0', name: 'Local source', displayName: 'Local', lang: 'en', supportsLatest: false, iconUrl: null },
              { id: '55', name: 'Bilibili', displayName: 'Bilibili', lang: 'zh', supportsLatest: true, iconUrl: null },
              { id: '666', name: 'Broken', displayName: 'Broken', lang: 'zh', supportsLatest: false, iconUrl: null },
              { id: '101', name: 'Mangakakalot', displayName: 'Mangakakalot', lang: 'en', supportsLatest: true, iconUrl: null }
            ]
          }
        }
      })
    }
    if (body.query.includes('fetchSourceManga')) {
      const input = body.variables.input
      if (input.source === '666') {
        return reply(200, { data: null, errors: [{ message: 'Exception while fetching data (/fetchSourceManga) : java.lang.RuntimeException: source down\n\tat x' }] })
      }
      const mangas =
        input.type === 'SEARCH'
          ? [{ id: 13, title: `搜索 ${input.query}`, thumbnailUrl: '/api/v1/manga/13/thumbnail' }]
          : [{ id: input.type === 'LATEST' ? 12 : 11, title: '热门一', author: 'Author A', artist: null, thumbnailUrl: '/api/v1/manga/11/thumbnail' }]
      return reply(200, { data: { fetchSourceManga: { hasNextPage: input.type !== 'SEARCH', mangas } } })
    }
    if (body.query.includes('fetchMangaAndChapters')) {
      return reply(200, {
        data: {
          fetchMangaAndChapters: {
            manga: { id: 11, title: '热门一', author: 'Author A', artist: null, description: '简介', thumbnailUrl: '/api/v1/manga/11/thumbnail' },
            chapters: [
              { id: 103, name: '第3话', chapterNumber: 3, sourceOrder: 3 },
              { id: 101, name: '第1话', chapterNumber: 1, sourceOrder: 1 },
              { id: 999, name: '特别篇', chapterNumber: -1, sourceOrder: 0 }
            ]
          }
        }
      })
    }
    if (body.query.includes('fetchChapterPages')) {
      return reply(200, { data: { fetchChapterPages: { pages: ['/api/v1/manga/11/chapter/1/page/0', '/api/v1/manga/11/chapter/1/page/1'] } } })
    }
    return reply(400, { errors: [{ message: 'unknown operation' }] })
  })

  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await server.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await server.ssrLoadModule('/src/main/comicRemoteService.ts')
    const { SuwayomiServerStore } = await server.ssrLoadModule('/src/main/suwayomiServerStore.ts')
    const { getSuwayomiServerAuthScopeId } = await server.ssrLoadModule('/src/shared/comics/suwayomiClient.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = { getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' }) }
    const pluginManager = new PluginManager(pluginsDir, settingsStore, {})
    const authStore = new ComicAuthStore(pluginsDir)
    const comicCache = new ComicManifestCache(8)
    const service = new ComicRemoteService({
      db,
      paths,
      authStore,
      pluginManager,
      comicCache,
      checkHostSafety: async (url) => url.origin === srv.origin,
      createConnection: (rootUrl) => async (url) => {
        if (url.origin !== srv.origin || url.origin !== rootUrl.origin) throw new Error('blocked')
        return {}
      }
    })
    const store = new SuwayomiServerStore(pluginsDir)

    // Basic auth server: secrets land in the scoped auth store, the record only carries key names
    const saved = service.saveSuwayomiServer({
      name: '测试书库',
      serverUrl: `${srv.origin}/`,
      authMode: 'basic',
      defaultLangs: ['zh'],
      auth: { username: 'admin', password: 'secret' }
    })
    assert.equal(saved.serverUrl, srv.origin)
    assert.deepEqual([...saved.configuredAuthKeys].sort(), ['password', 'username'])
    assert.equal(store.get(saved.id).authMode, 'basic')
    assert.equal(JSON.stringify(store.list()).includes('secret'), false, 'record file never stores secrets')

    acceptedAuthorization = `Basic ${Buffer.from('admin:secret').toString('base64')}`
    const tested = await service.testSuwayomiServer({ id: saved.id, name: '测试书库', serverUrl: srv.origin })
    assert.deepEqual({ ok: tested.ok, version: tested.version, sourceCount: tested.sourceCount }, { ok: true, version: '2.0.0', sourceCount: 4 })

    const sources = await service.listSuwayomiServerSources(saved.id)
    assert.deepEqual(sources.map((s) => s.id), ['101', '55', '666'], 'Local source removed, sorted by language then name')

    const popular = await service.browseSuwayomiServer(saved.id, '55', 'popular', 1)
    assert.equal(popular.sourceId, 'builtin:suwayomi')
    assert.equal(popular.items[0].url, `${srv.origin}/manga/11`)
    assert.equal(popular.items[0].coverUrl, `${srv.origin}/api/v1/manga/11/thumbnail`)
    assert.equal(popular.hasNextPage, true)
    const latest = await service.browseSuwayomiServer(saved.id, '55', 'latest', 1)
    assert.equal(latest.items[0].url, `${srv.origin}/manga/12`)
    assert.equal(graphRequests.filter((r) => r.variables.input?.type === 'LATEST').length, 1)

    const searched = await service.searchSuwayomiServer(saved.id, '测试')
    assert.equal(searched.pages.length, 2, 'aggregate search covers every loaded sub-source; defaultLangs only orders them')
    assert.deepEqual(searched.pages.map((p) => p.sourceName).sort(), ['Bilibili', 'Mangakakalot'])
    assert.equal(searched.errors.length, 1)
    assert.equal(searched.errors[0].sourceId, '666')
    assert.equal(searched.errors[0].message, 'source down')

    const thumb = await service.fetchSuwayomiThumbnail(saved.id, `${srv.origin}/api/v1/manga/11/thumbnail`)
    assert.ok(thumb?.startsWith('data:image/png;base64,'), 'thumbnail goes through the authenticated same-origin proxy')
    assert.equal(await service.fetchSuwayomiThumbnail(saved.id, 'https://elsewhere.example/cover.png'), null)

    // Preview and import bind the saved server's scope automatically (no explicit authScopeId)
    const preview = await service.previewComicSeries(`${srv.origin}/manga/11`)
    assert.equal(preview.sourceId, 'builtin:suwayomi')
    assert.equal(preview.title, '热门一')
    assert.equal(preview.chapterCount, 3)

    const imported = await service.importComicUrl(`${srv.origin}/manga/11`)
    assert.equal(imported.manifest.sourceMeta.suwayomiServerId, saved.id)
    assert.equal(imported.manifest.sourceMeta.authScopeId, getSuwayomiServerAuthScopeId(saved.id))
    assert.equal(imported.manifest.chapters.length, 3)
    const lazyChapter = imported.manifest.chapters.find((ch) => ch.remoteId === '101')
    assert.ok(lazyChapter, 'chapter keeps its Suwayomi id for lazy page loading')
    assert.equal(lazyChapter.pages, undefined, 'pages are not stored until first read')
    const pageResult = await service.ensureComicChapterPages(imported.doc.id, lazyChapter.id)
    assert.ok(pageResult, 'lazy chapter pages resolve')
    assert.ok(
      graphRequests.some((r) => r.query.includes('fetchChapterPages') && r.variables.input.chapterId === 101),
      'chapter pages are fetched with the chapter id'
    )
    assert.equal(graphRequests.filter((r) => /enqueue|downloadChapter/i.test(r.query)).length, 0, 'no server-side downloads queued')
    assert.ok(
      graphRequests.every((r) => r.authorization === acceptedAuthorization),
      'every GraphQL call carries the scoped Basic credentials'
    )

    // ui_login: first use logs in, the token is persisted to the scoped store, and a rotated server token refreshes once
    const uiServer = service.saveSuwayomiServer({
      id: saved.id,
      name: '测试书库',
      serverUrl: srv.origin,
      authMode: 'ui_login',
      auth: { username: 'admin', password: 'secret' }
    })
    assert.equal(uiServer.authMode, 'ui_login')
    acceptedAuthorization = null
    loginCount = 0
    await service.testSuwayomiServer({ id: saved.id, name: '测试书库', serverUrl: srv.origin })
    assert.equal(loginCount, 1)
    assert.equal(authStore.getAuth(getSuwayomiServerAuthScopeId(saved.id)).apiKey, 'token-1')
    acceptedAuthorization = 'Bearer token-server-rotated'
    const refreshed = await service.browseSuwayomiServer(saved.id, '55', 'popular', 1)
    assert.equal(refreshed.items.length, 1)
    assert.equal(loginCount, 2, 'exactly one automatic re-login on 401')
    assert.equal(authStore.getAuth(getSuwayomiServerAuthScopeId(saved.id)).apiKey, 'token-2', 'refreshed token is persisted')

    // Delete removes the record and every scoped secret
    service.deleteSuwayomiServer(saved.id)
    assert.deepEqual(service.listSuwayomiServers(), [])
    assert.deepEqual(authStore.getAuth(getSuwayomiServerAuthScopeId(saved.id)), {})
    db.close?.()
  } finally {
    await server.close()
    await srv.close()
  }
})

test('Suwayomi and Android wiring: IPC, preload, nativeBridge, and Kotlin HTTP/auth changes are connected; no private server addresses in source', async () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const ipc = read('src/main/ipc.ts')
  const preload = read('src/preload/index.ts')
  const bridge = read('src/mobile/nativeBridge.ts')
  for (const channel of ['suwayomi:list-servers', 'suwayomi:save-server', 'suwayomi:delete-server', 'suwayomi:test-server', 'suwayomi:list-sources', 'suwayomi:browse', 'suwayomi:search', 'suwayomi:fetch-thumbnail']) {
    assert.ok(ipc.includes(`'${channel}'`), `ipc registers ${channel}`)
    assert.ok(preload.includes(`'${channel}'`), `preload exposes ${channel}`)
  }
  assert.match(ipc, /comic:preview-series', \(_e, url: string, sourceId\?: string, options\?: \{ authScopeId\?: string \}\)/)
  for (const method of ['listSuwayomiServers', 'saveSuwayomiServer', 'deleteSuwayomiServer', 'testSuwayomiServer', 'listSuwayomiServerSources', 'browseSuwayomiServer', 'searchSuwayomiServer', 'fetchSuwayomiThumbnail']) {
    assert.ok(bridge.includes(`${method}:`), `nativeBridge implements ${method}`)
  }
  assert.match(bridge, /previewComicSeries: \(url, sourceId, options\) =>/)

  const kotlin = (name) => read(`android/app/src/main/java/com/moonbeam/reader/${name}`)
  const siteHttp = kotlin('SiteHttpClient.kt')
  assert.ok(siteHttp.includes('"content-type" to "Content-Type"'))
  assert.match(siteHttp, /body: String\? = null,\s*allowCustomHeaders: Boolean = false/)
  assert.ok(siteHttp.includes('activeHeaders.keys.retainAll(CROSS_ORIGIN_KEPT_HEADERS)'), 'cross-origin redirects keep only standard headers')
  assert.ok(siteHttp.includes('setFixedLengthStreamingMode(bodyBytes.size)'), 'POST bodies are written with a fixed length')
  assert.ok(siteHttp.includes('code in 301..303'), 'POST switches to GET on 301/302/303')
  const authStore = kotlin('ComicAuthStore.kt')
  assert.ok(authStore.includes('authMode == "none" -> Unit'), 'native auth honours authMode none')
  assert.ok(authStore.includes('authMode != "ui_login" &&'), 'native auth never falls back to Basic for ui_login')
  assert.ok(authStore.includes('applyCustomHeadersJson(out, auth["customHeadersJson"])'))
  const mainActivity = kotlin('MainActivity.kt')
  assert.ok(mainActivity.includes('req.optString("body").ifEmpty { null }'))
  assert.ok(mainActivity.includes('allowCustomHeaders = true'))
  assert.ok(kotlin('ComicArchive.kt').includes('allowCustomHeaders = true'))

  const privacyHits = []
  for (const dir of ['src', 'tests']) {
    const walk = (p) => {
      for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
        const full = path.join(p, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.(ts|tsx|mjs|kt|css|md)$/.test(entry.name) && /43\.226\.58\.235|api\.mangadex\.org/.test(fs.readFileSync(full, 'utf8'))) privacyHits.push(full)
      }
    }
    walk(path.join(REPO_ROOT, dir))
  }
  assert.deepEqual(privacyHits, [], 'source and tests contain no private server addresses')
})

test('Android ui_login: native suwayomi:login RPC keeps secrets in Keystore and JS retries once on 401', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const mainActivity = read('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt')
  assert.ok(mainActivity.includes('"suwayomi:login" -> handleSuwayomiLogin(args.getJSONObject(0))'), 'suwayomi:login is dispatched')
  assert.match(mainActivity, /comicNetMethods = setOf\([\s\S]*?"suwayomi:login"[\s\S]*?\)/, 'suwayomi:login runs on the network executor')
  const loginFn = mainActivity.match(/private fun handleSuwayomiLogin\(req: JSONObject\): JSONObject \{([\s\S]*?)\n    \}\n/)
  assert.ok(loginFn, 'handleSuwayomiLogin exists')
  assert.ok(loginFn[1].includes('comicAuthStore.getAuth(scopeId)'), 'stored credentials are read natively')
  assert.ok(loginFn[1].includes('comicAuthStore.saveAuth(scopeId, JSONObject().put("apiKey", token))'), 'token is persisted as apiKey')
  assert.ok(loginFn[1].includes('if (!persist) put("accessToken", token)') || loginFn[1].includes('if (!persist)'), 'token is only returned for unsaved tests')
  const returned = loginFn[1].slice(loginFn[1].lastIndexOf('return JSONObject()'))
  assert.ok(!/password|username/.test(returned), 'the value returned to JS carries no credentials')
  assert.ok(loginFn[1].includes('allowCustomHeaders = true') && loginFn[1].includes('explicitLanOrigin = origin'), 'login reuses the SSRF-safe, origin-pinned client')

  const comicService = read('src/mobile/comics/androidComicService.ts')
  assert.match(comicService, /export async function loginAndroidSuwayomiServer\(/)
  assert.match(comicService, /withUiLoginRetry\(http, authScopeId, invokeNative\)/, 'every Suwayomi context retries 401 after native login')
  assert.match(comicService, /if \(res\.status !== 401\) return res[\s\S]*?persist: true/, 'the retry logs in with persist true before a single retry')
  const suwayomiService = read('src/mobile/comics/androidSuwayomiService.ts')
  assert.ok(suwayomiService.includes("authMode === 'ui_login'") && suwayomiService.includes('persist: false'), 'unsaved ui_login tests use a memory-only token')
  assert.ok(suwayomiService.includes("authMode: 'bearer', apiKey: accessToken"), 'the test connection authenticates with the returned token')
})

test('Unified comic source center UI wiring: flat + menu, smart paste, merged manager, inline panels, bookshelf focus, contrast, privacy', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

  // Flat + menu and smart paste on both platforms; paste never writes a global credential scope
  const desktopMenu = read('src/renderer/src/components/BookshelfControls.tsx')
  const mobileMenu = read('src/mobile/components/MobileBookshelf.tsx')
  for (const [name, src] of [['BookshelfControls.tsx', desktopMenu], ['MobileBookshelf.tsx', mobileMenu]]) {
    assert.ok(!src.includes('添加漫画…') && !src.includes("setAddPanelMode('comic')") && !src.includes("setImportSheetPage('comic')"), `${name} has no nested comic sub-menu`)
    assert.ok(src.includes('detectUrlImportKind(') && src.includes("'自动'") && src.includes("'文档站'") && src.includes("'漫画'"), `${name} offers smart 自动 / 文档站 / 漫画 link modes`)
    assert.ok(src.includes('window.api.importComicUrl(url)'), `${name} imports comic links without a source scope`)
    assert.ok(!src.includes('saveComicSourceAuth'), `${name} never writes global credentials from the paste panel`)
  }
  assert.ok(desktopMenu.includes('粘贴链接') && desktopMenu.includes('浏览漫画源') && desktopMenu.includes('本地漫画目录'), 'desktop + menu lists the four direct actions')
  assert.ok(mobileMenu.includes('粘贴链接') && mobileMenu.includes('浏览漫画源') && mobileMenu.includes('本地漫画目录'), 'mobile + menu lists the four direct actions')

  // Unified source center: removed duplicate header icons, unified selector, empty states, mounted components
  const removedIcons = ['aria-label="本地漫画目录"', 'aria-label="导入漫画网址"', 'aria-label="添加 OPDS 书库"', 'aria-label="漫画网址"', 'aria-label="OPDS 书库"']
  const desktopDiscover = read('src/renderer/src/components/ComicDiscoverView.tsx')
  const mobileDiscover = read('src/mobile/components/MobileComicDiscoverView.tsx')
  for (const [name, src] of [['ComicDiscoverView.tsx', desktopDiscover], ['MobileComicDiscoverView.tsx', mobileDiscover]]) {
    for (const label of removedIcons) assert.ok(!src.includes(label), `${name} header no longer carries ${label}`)
    assert.ok(src.includes('`suwayomi:${srv.id}`') && src.includes('`opds:${lib.id}`'), `${name} selects Suwayomi and OPDS targets through one selector`)
    assert.ok(src.includes('未配置漫画源') && src.includes('添加漫画源'), `${name} shows the zero-source empty state with 添加漫画源`)
    assert.ok(src.includes('onOpdsLibrariesChanged') && src.includes('focusTarget'), `${name} accepts focusTarget and reports library changes`)
  }
  assert.ok(desktopDiscover.includes('ComicSourceManagerModal') && desktopDiscover.includes('ComicSuwayomiPanel') && desktopDiscover.includes('ComicOpdsInlinePanel'), 'desktop source center mounts the manager, Suwayomi panel, and OPDS panel')
  assert.ok(mobileDiscover.includes('MobileComicSourceManagerSheet') && mobileDiscover.includes('MobileComicSuwayomiPanel') && mobileDiscover.includes('MobileComicOpdsInlinePanel'), 'mobile source center mounts the manager sheet, Suwayomi panel, and OPDS panel')

  // Bookshelf OPDS cards route straight into the source center
  const app = read('src/renderer/src/App.tsx')
  const bookshelf = read('src/renderer/src/components/Bookshelf.tsx')
  const mobileApp = read('src/mobile/MobileApp.tsx')
  assert.ok(app.includes('discoverFocusTarget') && app.includes('onOpdsLibrariesChanged={setOpdsLibraries}') && app.includes("targetId: `opds:${libraryId}`"), 'desktop App routes OPDS cards to the source center')
  assert.ok(bookshelf.includes('focusTarget={discoverFocusTarget}') && bookshelf.includes('onOpdsLibrariesChanged={onOpdsLibrariesChanged}'), 'desktop Bookshelf forwards focus and library changes')
  assert.ok(mobileApp.includes('discoverFocusTarget') && mobileApp.includes('focusTarget={discoverFocusTarget}') && mobileApp.includes('onOpdsLibrariesChanged={setOpdsLibraries}'), 'mobile App routes OPDS cards to the source center')

  // Managers: three add kinds, connection test, custom headers, and no hard-coded sites or native selects
  const desktopManager = read('src/renderer/src/components/ComicSourceManagerModal.tsx')
  const mobileManager = read('src/mobile/components/MobileComicSourceManagerSheet.tsx')
  for (const [name, src] of [['ComicSourceManagerModal.tsx', desktopManager], ['MobileComicSourceManagerSheet.tsx', mobileManager]]) {
    assert.ok(src.includes("'Suwayomi'") && src.includes("'OPDS 书库'") && src.includes("'自定义规则'"), `${name} offers Suwayomi / OPDS 书库 / 自定义规则`)
    assert.ok(src.includes('testSuwayomiServer') && src.includes('saveSuwayomiServer') && src.includes('saveOpdsLibrary'), `${name} tests and saves servers and libraries`)
    assert.ok(src.includes('parseCustomHeadersText'), `${name} validates custom headers`)
    assert.ok(src.includes('http://localhost:4567') && src.includes('https://example.com/opds/v1.2/catalog'), `${name} uses only generic example addresses`)
    assert.ok(!/<select[\s>]/.test(src), `${name} has no native select`)
  }
  assert.ok(!/<select[\s>]/.test(read('src/renderer/src/components/ComicOpdsInlinePanel.tsx')) && !/<select[\s>]/.test(read('src/renderer/src/components/ComicSuwayomiPanel.tsx')), 'desktop inline panels have no native select')

  // Inline panels call the right APIs
  const suwayomiPanel = read('src/renderer/src/components/ComicSuwayomiPanel.tsx')
  const mobileSuwayomiPanel = read('src/mobile/components/MobileComicSuwayomiPanel.tsx')
  for (const [name, src] of [['ComicSuwayomiPanel.tsx', suwayomiPanel], ['MobileComicSuwayomiPanel.tsx', mobileSuwayomiPanel]]) {
    for (const api of ['listSuwayomiServerSources', 'browseSuwayomiServer', 'searchSuwayomiServer', 'fetchSuwayomiThumbnail']) {
      assert.ok(src.includes(api), `${name} uses ${api}`)
    }
    assert.ok(src.includes("'__all_sub__'") || src.includes('SUWAYOMI_ALL_SUB_VALUE'), `${name} offers the aggregate sub-source option`)
  }
  const opdsPanel = read('src/renderer/src/components/ComicOpdsInlinePanel.tsx')
  const mobileOpdsPanel = read('src/mobile/components/MobileComicOpdsInlinePanel.tsx')
  for (const [name, src] of [['ComicOpdsInlinePanel.tsx', opdsPanel], ['MobileComicOpdsInlinePanel.tsx', mobileOpdsPanel]]) {
    for (const api of ['browseOpdsCatalog', 'fetchOpdsThumbnail', 'expandOpenSearchTemplate', 'getOpdsLibraryAuthScopeId']) {
      assert.ok(src.includes(api), `${name} uses ${api}`)
    }
  }

  // Contrast: the new interactive states use --accent on --accent-soft, never --accent-text on soft backgrounds
  const shelfCss = read('src/renderer/src/styles/bookshelf-controls.css')
  const mobileCss = read('src/mobile/styles/mobile.css')
  const activeMode = shelfCss.match(/\.shelf-add-mode\.is-active \{([^}]*)\}/)
  assert.ok(activeMode && activeMode[1].includes('var(--accent-soft)') && activeMode[1].includes('var(--accent)') && !activeMode[1].includes('--accent-text'), 'desktop paste mode active state uses accent on soft')
  const mobileActive = mobileCss.match(/\.m-paste-mode\.is-active \{([^}]*)\}/)
  assert.ok(mobileActive && mobileActive[1].includes('var(--accent-soft)') && mobileActive[1].includes('var(--accent)') && !mobileActive[1].includes('--accent-text'), 'mobile paste mode active state uses accent on soft')
  for (const [name, src] of [['ComicSourceManagerModal.tsx', desktopManager], ['ComicOpdsInlinePanel.tsx', opdsPanel], ['ComicSuwayomiPanel.tsx', suwayomiPanel], ['MobileComicSourceManagerSheet.tsx', mobileManager], ['MobileComicOpdsInlinePanel.tsx', mobileOpdsPanel], ['MobileComicSuwayomiPanel.tsx', mobileSuwayomiPanel]]) {
    assert.ok(!src.includes('--accent-text'), `${name} never uses --accent-text`)
  }

  // Privacy: no private server address anywhere the project ships or documents
  const privateAddress = /43\.226\.58\.235/
  const hits = []
  const walk = (dir, pattern) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full, pattern)
      else if (pattern.test(entry.name) && privateAddress.test(fs.readFileSync(full, 'utf8'))) hits.push(full)
    }
  }
  walk(path.join(REPO_ROOT, 'src'), /\.(ts|tsx|css|mjs)$/)
  walk(path.join(REPO_ROOT, 'tests'), /\.(ts|mjs)$/)
  walk(path.join(REPO_ROOT, 'android/app/src/main/java'), /\.kt$/)
  for (const readme of ['README.md', 'README.en.md']) {
    if (privateAddress.test(read(readme))) hits.push(readme)
  }
  assert.deepEqual(hits, [], 'no private server address in source, tests, Android, or README')
})

test('Runtime regression guards: Suwayomi preview/import source id, fallback selection, preview cover proxy, mobile refresh, Android scope', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const desktopDiscover = read('src/renderer/src/components/ComicDiscoverView.tsx')
  const mobileDiscover = read('src/mobile/components/MobileComicDiscoverView.tsx')

  for (const [name, src] of [['ComicDiscoverView.tsx', desktopDiscover], ['MobileComicDiscoverView.tsx', mobileDiscover]]) {
    assert.ok(src.includes('SUWAYOMI_SOURCE_ID'), `${name} imports SUWAYOMI_SOURCE_ID`)
    assert.ok(src.includes('previewComicSeries(item.url, scope ? SUWAYOMI_SOURCE_ID : item.sourceId'), `${name} previews Suwayomi items under builtin:suwayomi`)
    assert.ok(src.includes('importComicUrl(previewItem.url, previewScope ? SUWAYOMI_SOURCE_ID : previewItem.sourceId'), `${name} imports Suwayomi items under builtin:suwayomi`)
    assert.ok(src.includes('const fallbackTarget = suwayomiServers[0]'), `${name} computes a Suwayomi/OPDS fallback target`)
    assert.ok(src.includes('setSelectedSourceId(fallbackTarget)'), `${name} falls back to a configured Suwayomi/OPDS target when no custom sources exist`)
    assert.ok(src.includes('添加 Suwayomi 服务器、OPDS 书库或自定义 JSON / JS 图源'), `${name} empty state names all three source kinds`)
    assert.ok(src.includes('setSuwayomiSearchQuery(\'\')') && src.includes('setOpdsSearchQuery(\'\')'), `${name} clears stale search terms when switching sources`)
    assert.ok(src.includes('previewScope\n      ? window.api.fetchSuwayomiThumbnail(previewScope.suwayomiServerId, previewData.coverUrl)'), `${name} loads Suwayomi preview covers through the authenticated proxy`)
    assert.ok(src.includes('[previewData?.coverUrl, previewItem, previewScope, thumbs]'), `${name} tracks previewScope in the cover effect`)
  }
  assert.ok(desktopDiscover.includes('const browseSource = isOpdsTarget || isSuwayomiTarget ? null'), 'desktop browseSource is null for OPDS/Suwayomi targets')
  assert.ok(mobileDiscover.includes('disabled={(loading && !isOpdsTarget && !isSuwayomiTarget) || !hasAnyBrowsableTarget}'), 'mobile refresh is not disabled by searchDisabled for OPDS without OpenSearch')
  assert.ok(!mobileDiscover.includes('|| searchDisabled}'), 'mobile refresh no longer depends on searchDisabled')

  const androidSvc = read('src/mobile/comics/androidSuwayomiService.ts')
  assert.ok(androidSvc.includes('const overridesPrimaryCredential = Boolean(explicitAuth?.username || explicitAuth?.password || explicitAuth?.apiKey)'), 'Android test keeps stored scope unless a primary credential is overridden')
  assert.ok(androidSvc.includes('const keepStoredScope = authMode === \'ui_login\' ? !explicitAuth : !overridesPrimaryCredential'), 'Android test scope gate is mode-aware')
  assert.ok(androidSvc.includes('...(scopeId && keepStoredScope ? { authScopeId: scopeId } : {})'), 'Android test injects the stored scope when keepStoredScope')
})

test('Copy polish and form feedback: no parenthetical hints, auto-recognition removed, advanced toggles with chevron, visible field validation', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const desktopPaste = read('src/renderer/src/components/BookshelfControls.tsx')
  const mobilePaste = read('src/mobile/components/MobileBookshelf.tsx')
  const desktopMgr = read('src/renderer/src/components/ComicSourceManagerModal.tsx')
  const mobileMgr = read('src/mobile/components/MobileComicSourceManagerSheet.tsx')
  const desktopPanel = read('src/renderer/src/components/ComicSuwayomiPanel.tsx')
  const mobilePanel = read('src/mobile/components/MobileComicSuwayomiPanel.tsx')
  const parenHints = ['高级自定义（', 'UI 登录 (JWT)', '自定义规则（', '默认语言（', '全部子源（', '已添加 (', '未导入任何图源（', '展开', '收起']

  // Paste panels: no auto-recognition wording, badge-only hints, submit never disabled by empty input
  for (const [name, src] of [['BookshelfControls.tsx', desktopPaste], ['MobileBookshelf.tsx', mobilePaste]]) {
    assert.ok(!src.includes('自动识别'), `${name} drops the auto-recognition copy`)
    assert.ok(!src.includes('将按漫画导入') && !src.includes('将按文档站导入') && !src.includes('文档站 · 漫画网址自动识别'), `${name} drops the verbose link hints`)
    assert.ok(!/disabled=\{!(link|pasteDraft)\.trim\(\)/.test(src), `${name} does not disable submit for empty input`)
    assert.ok(src.includes('请先粘贴网址'), `${name} explains an empty submit`)
    assert.ok(src.includes('is-invalid') && src.includes('aria-invalid'), `${name} highlights the invalid input visually`)
    assert.ok(src.includes('AlertCircle'), `${name} shows the error with an icon`)
  }
  assert.ok(desktopPaste.includes('shelf-add-cap is-native') && desktopPaste.includes("'漫画' : '文档站'"), 'desktop link hint is an icon badge')
  assert.ok(mobilePaste.includes('文档站 · 漫画网址') && !mobilePaste.includes('自动识别文档站或单部漫画网址'), 'mobile + drawer subtitle is concise')

  // Managers and panels: no parenthetical hints, toggle with chevron, validation with dots and icons
  for (const [name, src] of [['ComicSourceManagerModal.tsx', desktopMgr], ['MobileComicSourceManagerSheet.tsx', mobileMgr], ['ComicSuwayomiPanel.tsx', desktopPanel], ['MobileComicSuwayomiPanel.tsx', mobilePanel]]) {
    for (const hint of parenHints) assert.ok(!src.includes(hint), `${name} has no parenthetical or stale hint "${hint}"`)
  }
  for (const [name, src] of [['ComicSourceManagerModal.tsx', desktopMgr], ['MobileComicSourceManagerSheet.tsx', mobileMgr]]) {
    assert.ok(src.includes('高级设置') && src.includes('ChevronDown') && src.includes('SlidersHorizontal'), `${name} advanced toggle has icon + chevron`)
    assert.ok(/is-open/.test(src) && /ChevronDown/.test(src), `${name} rotates the chevron when open`)
    assert.ok(!/disabled=\{busy \|\| !/.test(src), `${name} buttons are disabled only while busy`)
    assert.ok(src.includes('requireFields(') && src.includes("[data-field=\"") && src.includes('is-invalid') && src.includes('aria-invalid'), `${name} validates missing fields visually`)
    assert.ok(src.includes('AlertCircle') && src.includes('请填写'), `${name} shows missing-field hints with an icon`)
    assert.ok(src.includes('CheckCircle2'), `${name} marks a passed connection test with an icon`)
  }
  assert.ok(desktopMgr.includes('comic-req-dot') && mobileMgr.includes('m-req-dot'), 'required fields carry a red dot')
  assert.match(desktopMgr, /async function testSuwayomi\(\): Promise<void> \{\s*if \(!requireFields\(\[\['sUrl'/, 'desktop test connection validates only the server address')
  assert.match(mobileMgr, /async function testSuwayomi\(\): Promise<void> \{\s*if \(!requireFields\(\[\['sUrl'/, 'mobile test connection validates only the server address')
  assert.match(desktopMgr, /async function saveSuwayomi\(\): Promise<void> \{\s*if \(!requireFields\(\[\['sName'/, 'desktop save validates the name first')
  assert.match(mobileMgr, /async function saveSuwayomi\(\): Promise<void> \{\s*if \(!requireFields\(\[\['sName'/, 'mobile save validates the name first')
  for (const [name, src] of [['ComicSuwayomiPanel.tsx', desktopPanel], ['MobileComicSuwayomiPanel.tsx', mobilePanel]]) {
    assert.ok(src.includes('buildSuwayomiSubSourceGroups') && read('src/shared/comics/suwayomiSourceGrouping.ts').includes("label: '全部子源'"), `${name} takes the plain 全部子源 label from the shared grouping`)
  }

  // Styles: chevron rotation, invalid highlight, and no accent-text on the new soft surfaces
  const comicCss = read('src/renderer/src/styles/comic.css')
  const mobileCss = read('src/mobile/styles/mobile.css')
  const shelfCss = read('src/renderer/src/styles/bookshelf-controls.css')
  assert.ok(comicCss.includes('.comic-adv-chevron.is-open') && comicCss.includes('rotate(180deg)'), 'desktop chevron rotates on open')
  assert.ok(mobileCss.includes('.m-adv-chevron.is-open') && mobileCss.includes('rotate(180deg)'), 'mobile chevron rotates on open')
  assert.ok(comicCss.includes('.form-input.is-invalid') && mobileCss.includes('.m-input.is-invalid') && shelfCss.includes('.form-input.is-invalid'), 'invalid fields are highlighted on all surfaces')
  for (const [name, css, selector] of [['comic.css', comicCss, '.comic-test-ok'], ['mobile.css', mobileCss, '.m-test-ok']]) {
    const block = css.slice(css.indexOf(selector), css.indexOf('}', css.indexOf(selector)))
    assert.ok(!block.includes('--accent-text'), `${name} ${selector} never uses --accent-text`)
  }
})

test('Alignment polish: mobile manager labels wrap text and markers in a span, error banners align icon and text, and the delete confirm has no parenthetical', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const mobileMgr = read('src/mobile/components/MobileComicSourceManagerSheet.tsx')
  const mobileBookshelf = read('src/mobile/components/MobileBookshelf.tsx')
  const comicCss = read('src/renderer/src/styles/comic.css')
  const mobileCss = read('src/mobile/styles/mobile.css')
  const bareFieldLabel = /<label className="m-field">(?!<span>)/
  assert.ok(!bareFieldLabel.test(mobileMgr), 'every mobile manager field label wraps its text in a span')
  assert.ok(mobileBookshelf.includes('确认删除书库「{opdsMenuLibrary.name}」？已导入的漫画不受影响') && !mobileBookshelf.includes('？（已导入的漫画不受影响）'), 'delete-library confirm has no parenthetical')
  assert.ok(/\.comic-error-banner-msg \{\s*display: flex;\s*align-items: flex-start;\s*gap: 6px;/.test(comicCss), 'desktop error banner is a flex row with an aligned icon')
  assert.ok(/\.m-comic-error \{\s*display: flex;\s*align-items: flex-start;\s*gap: 6px;/.test(mobileCss), 'mobile error banner is a flex row with an aligned icon')
})

test('Mobile bottom sheets render through a body portal so header and tabbar stacking cannot clip them, and nested selects close first on back', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const sheet = read('src/mobile/components/MobileBottomSheet.tsx')
  const select = read('src/mobile/components/MobileSelect.tsx')
  assert.ok(sheet.includes("import { createPortal } from 'react-dom'"), 'MobileBottomSheet imports createPortal')
  assert.ok(sheet.includes('createPortal(sheet, document.body)'), 'MobileBottomSheet portals the sheet to document.body')
  assert.ok(sheet.includes('backPriority = 30') && sheet.includes('}, backPriority)'), 'MobileBottomSheet accepts and registers a back priority')
  assert.ok(sheet.includes('e.stopPropagation()'), 'backdrop dismissal does not bubble into outer sheets')
  assert.ok(select.includes('backPriority={60}'), 'nested MobileSelect registers a higher back priority than its host sheet')
})

test('Suwayomi sub-source grouping: language normalization, clean labels, aggregate options, defaults, target resolution, and interleaving', async () => {
  const server = await createModuleLoader()
  try {
    const grouping = await server.ssrLoadModule('/src/shared/comics/suwayomiSourceGrouping.ts')
    const { normalizeSuwayomiLangGroup, getSuwayomiLangLabel, formatSuwayomiSourceLabel, buildSuwayomiSubSourceGroups, resolveSuwayomiTargetSources, interleaveDiscoveryItems, isSuwayomiAggregateSelector } = grouping
    const src = (id, displayName, lang, name = displayName) => ({ id, name, displayName, lang, supportsLatest: true })

    // language normalization and labels
    for (const raw of ['zh', 'zh-Hans', 'zh-Hant', 'ZH-CN', 'zh-tw']) assert.equal(normalizeSuwayomiLangGroup(raw), 'zh', raw)
    assert.equal(normalizeSuwayomiLangGroup('all'), 'all')
    assert.equal(normalizeSuwayomiLangGroup('en-US'), 'en')
    assert.equal(normalizeSuwayomiLangGroup('jp'), 'ja')
    assert.equal(normalizeSuwayomiLangGroup('es-419'), 'es')
    assert.equal(normalizeSuwayomiLangGroup('pt-BR'), 'pt')
    assert.equal(normalizeSuwayomiLangGroup(''), 'other')
    assert.equal(getSuwayomiLangLabel('zh'), '中文')
    assert.equal(getSuwayomiLangLabel('all'), '多语言')
    assert.equal(getSuwayomiLangLabel('other'), '其他语言')
    assert.equal(getSuwayomiLangLabel('xx'), 'XX')

    // clean stripped labels, no parentheses left behind
    assert.equal(formatSuwayomiSourceLabel(src('1', 'MangaDex (zh)', 'zh', 'MangaDex')), 'MangaDex')
    assert.equal(formatSuwayomiSourceLabel(src('2', 'Foo (EN)', 'en')), 'Foo')

    // duplicate disambiguation inside one language group without parentheses
    const dup = buildSuwayomiSubSourceGroups([src('a', 'Foo (zh-Hans)', 'zh-Hans', 'Foo'), src('b', 'Foo (zh-Hant)', 'zh-Hant', 'Foo')])
    const dupLabels = dup.groups.find((g) => g.key === 'zh').options.filter((o) => o.value !== '__lang__:zh').map((o) => o.label)
    assert.ok(dupLabels.includes('Foo 简') && dupLabels.includes('Foo 繁'), `duplicates disambiguated: ${dupLabels}`)
    assert.ok(dupLabels.every((label) => !label.includes('(')), 'disambiguated labels have no parentheses')

    // aggregate placement, language aggregate, counts, and priority order
    const mixed = [src('z1', 'Z One', 'zh'), src('z2', 'Z Two', 'zh-Hans'), src('e1', 'E One', 'en'), src('j1', 'J One', 'ja'), src('k1', 'K One', 'ko'), src('a1', 'A One', 'all'), src('f1', 'F One', 'fr'), src('o1', 'O One', '')]
    const built = buildSuwayomiSubSourceGroups(mixed, [])
    assert.equal(built.groups[0].key, '__aggregate__')
    assert.equal(built.groups[0].options[0].value, '__all_sub__')
    assert.equal(built.groups[0].options[0].label, '全部子源')
    assert.deepEqual(built.groups.slice(1, 6).map((g) => g.key), ['zh', 'all', 'en', 'ja', 'ko'])
    assert.equal(built.groups.at(-1).key, 'other')
    const zhGroup = built.groups.find((g) => g.key === 'zh')
    assert.equal(zhGroup.label, '中文 · 2')
    assert.equal(zhGroup.options[0].value, '__lang__:zh')
    assert.equal(zhGroup.options[0].label, '全部中文')
    assert.equal(built.groups.find((g) => g.key === 'en').options.some((o) => o.value.startsWith('__lang__:')), false)

    // default selection
    assert.equal(buildSuwayomiSubSourceGroups([src('z1', 'Z One', 'zh'), src('z2', 'Z Two', 'zh'), src('e1', 'E One', 'en')]).defaultValue, '__lang__:zh')
    assert.equal(buildSuwayomiSubSourceGroups([src('z1', 'Z One', 'zh'), src('e1', 'E One', 'en')], ['en']).defaultValue, 'e1')
    assert.equal(buildSuwayomiSubSourceGroups([src('j1', 'J One', 'ja'), src('j2', 'J Two', 'ja')]).defaultValue, '__all_sub__')
    assert.equal(buildSuwayomiSubSourceGroups([src('e1', 'E One', 'en')]).defaultValue, 'e1')
    assert.equal(buildSuwayomiSubSourceGroups([src('k1', 'K One', 'ko'), src('k2', 'K Two', 'ko')], ['ko']).defaultValue, '__lang__:ko')

    // target resolution for aggregate, language, and concrete selectors
    const ordered = resolveSuwayomiTargetSources(mixed, '__all_sub__', ['en'])
    assert.equal(ordered[0].id, 'e1', 'preferred default language sorts first')
    assert.deepEqual(resolveSuwayomiTargetSources(mixed, '__lang__:zh').map((s) => s.id).sort(), ['z1', 'z2'])
    assert.deepEqual(resolveSuwayomiTargetSources(mixed, 'j1').map((s) => s.id), ['j1'])
    assert.equal(resolveSuwayomiTargetSources(mixed, null).length, mixed.length)
    assert.equal(isSuwayomiAggregateSelector('__all_sub__'), true)
    assert.equal(isSuwayomiAggregateSelector('__lang__:zh'), true)
    assert.equal(isSuwayomiAggregateSelector(''), true)
    assert.equal(isSuwayomiAggregateSelector('j1'), false)

    // round-robin interleave with dedupe and per-page cap
    const item = (url) => ({ sourceId: 's', sourceName: 'S', url, title: url, coverUrl: undefined })
    const pageA = { sourceId: 'a', sourceName: 'A', items: [item('a1'), item('a2'), item('a3')], page: 1, hasNextPage: false }
    const pageB = { sourceId: 'b', sourceName: 'B', items: [item('b1'), item('a1'), item('b2')], page: 1, hasNextPage: false }
    assert.deepEqual(interleaveDiscoveryItems([pageA, pageB]).map((i) => i.url), ['a1', 'b1', 'a2', 'a3', 'b2'])
    assert.deepEqual(interleaveDiscoveryItems([pageA, pageB], 2).map((i) => i.url), ['a1', 'b1', 'a2'])
  } finally {
    await server.close()
  }
})

test('Suwayomi aggregate batching: batch selection, concurrent browse with partial errors, latest fallback, and next-page propagation', async () => {
  const server = await createModuleLoader()
  try {
    const client = await server.ssrLoadModule('/src/shared/comics/suwayomiClient.ts')
    const { selectSuwayomiAggregateBatch, browseSuwayomiSources, finalizeAggregateResult, AGGREGATE_BROWSE_BATCH, AGGREGATE_SEARCH_BATCH } = client
    assert.equal(AGGREGATE_BROWSE_BATCH, 8)
    assert.equal(AGGREGATE_SEARCH_BATCH, 18)

    const targets = Array.from({ length: 20 }, (_, i) => i)
    assert.deepEqual(selectSuwayomiAggregateBatch(targets, 1, 8), { batch: targets.slice(0, 8), sourcePage: 1, hasMoreBatches: true })
    assert.deepEqual(selectSuwayomiAggregateBatch(targets, 3, 8), { batch: targets.slice(16, 20), sourcePage: 1, hasMoreBatches: false })
    assert.deepEqual(selectSuwayomiAggregateBatch(targets, 4, 8), { batch: targets.slice(0, 8), sourcePage: 2, hasMoreBatches: true })
    assert.deepEqual(selectSuwayomiAggregateBatch([1, 2], 5, 8), { batch: [1, 2], sourcePage: 5, hasMoreBatches: false })

    const sources = Array.from({ length: 10 }, (_, i) => ({ sourceId: `s${i}`, sourceName: `S${i}`, supportsLatest: i !== 0 }))
    const calls = []
    const runBrowse = (src, tab, sourcePage) => {
      calls.push({ id: src.sourceId, tab, sourcePage })
      if (src.sourceId === 's3') return Promise.reject(new Error('source offline'))
      return Promise.resolve({ sourceId: src.sourceId, sourceName: src.sourceName, items: [{ url: `${src.sourceId}/1`, title: src.sourceName, sourceId: src.sourceId, sourceName: src.sourceName }], page: sourcePage, hasNextPage: false })
    }
    const first = await browseSuwayomiSources(sources, runBrowse, 'latest', 1)
    assert.equal(calls.length, 8, 'first aggregate page fires one batch of 8 requests')
    assert.ok(calls.every((c) => c.sourcePage === 1))
    assert.equal(calls.find((c) => c.id === 's0').tab, 'popular', 'latest falls back to popular when unsupported')
    assert.equal(calls.find((c) => c.id === 's1').tab, 'latest')
    assert.equal(first.errors.length, 1, 'partial failures are isolated')
    assert.equal(first.errors[0].sourceId, 's3')
    assert.equal(first.pages.length, 7)
    assert.equal(first.pages.at(-1).hasNextPage, true, 'more batches propagate a next page')

    calls.length = 0
    const second = await browseSuwayomiSources(sources, runBrowse, 'popular', 2)
    assert.equal(calls.length, 2, 'the remaining batch covers the last two sources')
    assert.ok(second.pages.every((p) => !p.hasNextPage))

    const untouched = { pages: [{ sourceId: 'x', sourceName: 'X', items: [], page: 1, hasNextPage: false }], errors: [] }
    assert.equal(finalizeAggregateResult(untouched, false), untouched)
  } finally {
    await server.close()
  }
})

test('Suwayomi aggregate UI wiring: flat sub-source select, no language strip or early-return bug, searchable SelectMenu, and grouped mobile select', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const desktopPanel = read('src/renderer/src/components/ComicSuwayomiPanel.tsx')
  const mobilePanel = read('src/mobile/components/MobileComicSuwayomiPanel.tsx')
  const selectMenu = read('src/renderer/src/components/SelectMenu.tsx')
  const mobileSelect = read('src/mobile/components/MobileSelect.tsx')
  const comicCss = read('src/renderer/src/styles/comic.css')
  const globalCss = read('src/renderer/src/styles/global.css')
  const mobileCss = read('src/mobile/styles/mobile.css')

  for (const [name, src] of [['ComicSuwayomiPanel.tsx', desktopPanel], ['MobileComicSuwayomiPanel.tsx', mobilePanel]]) {
    assert.ok(!src.includes('langFilter') && !src.includes('availableLangs') && !src.includes('pickLang'), `${name} has no language filter state`)
    assert.ok(!src.includes('aria-label="语言筛选"') && !src.includes('comic-discover-lang-pills') && !src.includes('m-pill-row" role="group" aria-label="语言'), `${name} has no horizontal language strip`)
    assert.ok(!/if \(activeSub === SUWAYOMI_ALL_SUB_VALUE/.test(src) && !/activeSub === ALL_SUB_VALUE/.test(src), `${name} has no aggregate early return`)
    assert.ok(src.includes('buildSuwayomiSubSourceGroups(') && src.includes('interleaveDiscoveryItems(res.pages'), `${name} groups sub-sources and interleaves aggregate results`)
    assert.ok(src.includes('browseSuwayomiServer(server.id, activeSub, effectiveTab, page)') && src.includes('searchSuwayomiServer(server.id, query, activeSub, page)'), `${name} routes aggregate and concrete selectors through the same calls`)
    assert.ok(src.includes('+{errors.length - 2} 个子源暂不可用'), `${name} compacts partial errors`)
    assert.ok(!/（|\(聚合|全部子源（/.test(src), `${name} keeps copy free of parentheses`)
  }
  assert.ok(desktopPanel.includes('searchable={selectOptions.length > 8}') && desktopPanel.includes('搜索子源或语言…'), 'desktop sub-source select is searchable')
  assert.ok(mobilePanel.includes('variant="pill"') && mobilePanel.includes('groups={selectGroups}'), 'mobile sub-source select is grouped')

  // SelectMenu search: filtering, keyboard behavior in the field, Escape returns focus
  assert.ok(selectMenu.includes('keywords?: string') && selectMenu.includes('searchable?: boolean') && selectMenu.includes('searchPlaceholder'), 'SelectMenu declares search props and keywords')
  assert.ok(selectMenu.includes('visibleOptions') && selectMenu.includes('select-menu-search') && selectMenu.includes('fromSearch'), 'SelectMenu filters and handles keys from the search field')
  assert.ok(selectMenu.includes("if (fromSearch) triggerRef.current?.focus()") && selectMenu.includes("!fromSearch && event.key === ' '"), 'Escape returns focus and Space still types in the search field')
  // MobileSelect: group label and keyword matching
  assert.ok(mobileSelect.includes('keywords?: string') && mobileSelect.includes('groupHit') && mobileSelect.includes('o.keywords'), 'MobileSelect matches group labels and keywords')

  // Styles: language strip removed, single-row sub-bar, no accent-text on new surfaces
  assert.ok(!comicCss.includes('.comic-discover-lang-pills'), 'desktop language pill rule removed')
  assert.ok(/\.comic-discover-subbar \{[^}]*justify-content: space-between/.test(comicCss), 'desktop sub-bar is a single space-between row')
  assert.ok(/\.m-discover-subbar \{[^}]*justify-content: space-between/.test(mobileCss) && /\.m-discover-subbar \{[^}]*flex-direction: row/.test(mobileCss), 'mobile sub-bar is a single row')
  assert.ok(globalCss.includes('.select-menu-search') && !globalCss.slice(globalCss.indexOf('.select-menu-search {'), globalCss.indexOf('.select-menu-search {') + 400).includes('--accent-text'), 'select menu search never uses --accent-text')
})

test('Aggregate pagination survives an all-failed batch and the panels keep loading and empty states honest', async () => {
  const server = await createModuleLoader()
  try {
    const client = await server.ssrLoadModule('/src/shared/comics/suwayomiClient.ts')
    const sources = Array.from({ length: 10 }, (_, i) => ({ sourceId: `s${i}`, sourceName: `S${i}`, supportsLatest: true }))
    const allFail = () => Promise.reject(new Error('offline'))
    const failed = await client.browseSuwayomiSources(sources, allFail, 'popular', 1)
    assert.equal(failed.pages.length, 0, 'every source in batch 1 failed')
    assert.equal(failed.errors.length, 8)
    assert.equal(failed.hasNextPage, true, 'the user still gets a next page when more batches remain')

    const lastBatch = await client.browseSuwayomiSources(sources, allFail, 'popular', 2)
    assert.equal(lastBatch.hasNextPage, undefined, 'no next page once the final batch has no more sources')
  } finally {
    await server.close()
  }

  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const desktopPanel = read('src/renderer/src/components/ComicSuwayomiPanel.tsx')
  const mobilePanel = read('src/mobile/components/MobileComicSuwayomiPanel.tsx')
  for (const [name, src] of [['ComicSuwayomiPanel.tsx', desktopPanel], ['MobileComicSuwayomiPanel.tsx', mobilePanel]]) {
    assert.ok(src.includes('setHasNextPage(Boolean(res.hasNextPage || res.pages.some((p) => p.hasNextPage)))'), `${name} honours the aggregate hasNextPage flag`)
    assert.ok(src.includes('if (loadedCount > 0) setLoading(true)') && src.includes('setSubLoading(false)'), `${name} enters the loading state before leaving sub-source loading`)
    assert.ok(src.includes('!subLoading && !loading && subSources.length > 0 && items.length === 0 && !error'), `${name} guards the empty state against the initial flash`)
  }
  const globalCss = read('src/renderer/src/styles/global.css')
  const comicCss = read('src/renderer/src/styles/comic.css')
  assert.ok(/\.select-menu-search \{[^}]*top: -5px;/.test(globalCss), 'search bar sticks flush with the list padding')
  assert.ok(comicCss.includes('.comic-discover-subbar .comic-discover-source-select .select-menu-list {\n  max-height: 360px;\n}'), 'desktop sub-source list gets a comfortable height')
})

test('Suwayomi chapter ordering puts the prologue first and keeps unnumbered chapters last', async () => {
  const server = await createModuleLoader()
  try {
    const client = await server.ssrLoadModule('/src/shared/comics/suwayomiClient.ts')
    const ordered = client.sortSuwayomiChapters([
      { id: 'unnumbered', chapterNumber: -1, sourceOrder: 5 },
      { id: 'ch1', chapterNumber: 1, sourceOrder: 2 },
      { id: 'prologue', chapterNumber: 0, sourceOrder: 1 },
      { id: 'ch2', chapterNumber: 2, sourceOrder: 3 }
    ]).map((ch) => ch.id)
    assert.deepEqual(ordered, ['prologue', 'ch1', 'ch2', 'unnumbered'])
  } finally {
    await server.close()
  }
})

test('Thumbnail queue caps concurrency, flushes batches, cancels cleanly, and evicts the oldest entries outside keepKeys', async () => {
  const server = await createModuleLoader()
  try {
    const queue = await server.ssrLoadModule('/src/shared/comics/thumbnailQueue.ts')
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const waitFor = async (predicate) => {
      for (let i = 0; i < 200 && !predicate(); i += 1) await delay(10)
    }

    let inFlight = 0
    let maxInFlight = 0
    const tasks = Array.from({ length: 15 }, (_, i) => ({
      key: `k${i}`,
      load: async () => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await delay(5)
        inFlight -= 1
        return `data:${i}`
      }
    }))
    const batches = []
    queue.runThumbnailQueue(tasks, (batch) => batches.push(batch), { concurrency: 4, batchSize: 4 })
    await waitFor(() => batches.reduce((n, b) => n + Object.keys(b).length, 0) === 15)
    assert.equal(maxInFlight <= 4, true, 'never more than the concurrency cap in flight')
    assert.equal(maxInFlight >= 2, true, 'runs in parallel')
    assert.equal(batches.reduce((n, b) => n + Object.keys(b).length, 0), 15, 'every task result is delivered')
    assert.ok(batches.every((b) => Object.keys(b).length <= 4), 'batches honour the batch size')

    let started = 0
    const cancelled = []
    const slow = Array.from({ length: 10 }, (_, i) => ({
      key: `s${i}`,
      load: async () => {
        started += 1
        await delay(20)
        return `slow:${i}`
      }
    }))
    const cancel = queue.runThumbnailQueue(slow, (batch) => cancelled.push(batch), { concurrency: 2, batchSize: 1 })
    await delay(25)
    cancel()
    const startedAtCancel = started
    const deliveredAtCancel = cancelled.length
    await delay(120)
    assert.equal(started, startedAtCancel, 'no new tasks start after cancel')
    assert.equal(cancelled.length, deliveredAtCancel, 'no batches are delivered after cancel')

    const prev = { a: '1', b: '2', c: '3' }
    assert.deepEqual(Object.keys(queue.mergeThumbnailCache(prev, { d: '4' }, 3, new Set(['a']))).sort(), ['a', 'c', 'd'], 'the oldest unkept entry is evicted')
    assert.deepEqual(Object.keys(queue.mergeThumbnailCache({ a: '1', b: '2' }, { a: 'x' }, 1)), ['a'], 'a refreshed key becomes the newest entry')
    assert.equal(queue.mergeThumbnailCache({ a: '1' }, { a: 'x' }, 1).a, 'x', 'updates overwrite cached values')
  } finally {
    await server.close()
  }
})

test('Suwayomi forced refresh bypasses the source cache, connection counts skip the Local source, and labels drop language suffixes on desktop', async () => {
  const moduleServer = await createDesktopModuleLoader(false)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-suwayomi-refresh-'))
  const filesDir = path.join(root, 'files')
  const capturesDir = path.join(root, 'captures')
  const exportsDir = path.join(root, 'exports')
  const pluginsDir = path.join(root, 'plugins')
  for (const d of [filesDir, capturesDir, exportsDir, pluginsDir]) fs.mkdirSync(d, { recursive: true })
  const readBody = async (req) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    return Buffer.concat(chunks).toString('utf8')
  }

  let sourceQueries = 0
  let aboutWithNodes = true
  const srv = await startHttpServer(async (req, res) => {
    if (req.url !== '/api/graphql' || req.method !== 'POST') {
      res.writeHead(404)
      res.end()
      return
    }
    const body = JSON.parse(await readBody(req))
    const reply = (payload) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (body.query.includes('fetchSourceManga')) return reply({ data: { fetchSourceManga: { hasNextPage: false, mangas: [] } } })
    if (body.query.includes('aboutServer')) {
      return reply({
        data: {
          aboutServer: { version: '2.0.0' },
          sources: aboutWithNodes ? { nodes: [{ id: '0' }, { id: '1' }, { id: '2' }], totalCount: 99 } : { totalCount: 7 }
        }
      })
    }
    if (body.query.includes('sources { nodes { id name')) {
      sourceQueries += 1
      return reply({
        data: {
          sources: {
            nodes: [
              { id: '1', name: 'Foo', displayName: 'Foo (zh)', lang: 'zh', supportsLatest: true, iconUrl: null },
              { id: '2', name: 'Bar', displayName: 'Bar (en)', lang: 'en', supportsLatest: false, iconUrl: null }
            ]
          }
        }
      })
    }
    return reply({ data: null, errors: [{ message: 'unexpected query' }] })
  })

  try {
    const { LibraryDatabase } = await moduleServer.ssrLoadModule('/src/main/db.ts')
    const { ComicManifestCache } = await moduleServer.ssrLoadModule('/src/main/comicArchive.ts')
    const { ComicAuthStore } = await moduleServer.ssrLoadModule('/src/main/comicAuthStore.ts')
    const { PluginManager } = await moduleServer.ssrLoadModule('/src/main/pluginManager.ts')
    const { ComicRemoteService } = await moduleServer.ssrLoadModule('/src/main/comicRemoteService.ts')
    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const paths = {
      rootDir: root,
      dbPath: path.join(root, 'library.db'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      settingsPath: path.join(root, 'settings.json')
    }
    const settingsStore = { getPublicSettings: () => ({ pluginSafeMode: false, theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' }) }
    const service = new ComicRemoteService({
      db,
      paths,
      authStore: new ComicAuthStore(pluginsDir),
      pluginManager: new PluginManager(pluginsDir, settingsStore, {}),
      comicCache: new ComicManifestCache(8),
      checkHostSafety: async (url) => url.origin === srv.origin,
      createConnection: () => async () => ({})
    })

    const input = { name: '测试服务', serverUrl: srv.origin, authMode: 'none', defaultLangs: [], auth: {} }
    assert.equal((await service.testSuwayomiServer(input)).sourceCount, 2, 'the Local source (id 0) is excluded from the count')
    aboutWithNodes = false
    assert.equal((await service.testSuwayomiServer(input)).sourceCount, 7, 'totalCount is the fallback when nodes are absent')

    const saved = service.saveSuwayomiServer({ name: '测试服务', serverUrl: srv.origin, authMode: 'none', defaultLangs: [], auth: {} })
    await service.listSuwayomiServerSources(saved.id)
    await service.listSuwayomiServerSources(saved.id)
    assert.equal(sourceQueries, 1, 'the 10-minute cache serves repeat reads')
    await service.listSuwayomiServerSources(saved.id, true)
    assert.equal(sourceQueries, 2, 'forceRefresh bypasses the cache and refreshes it')

    const page = await service.browseSuwayomiServer(saved.id, '1', 'popular', 1)
    assert.equal(page.sourceName, 'Foo', 'the source label drops the redundant language suffix')
  } finally {
    await srv.close()
    await moduleServer.close()
  }
})

test('Suwayomi refresh, empty-state, badge, and thumbnail parity across desktop and mobile, plus discover-view and reader wiring', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const desktopPanel = read('src/renderer/src/components/ComicSuwayomiPanel.tsx')
  const mobilePanel = read('src/mobile/components/MobileComicSuwayomiPanel.tsx')
  const desktopDiscover = read('src/renderer/src/components/ComicDiscoverView.tsx')
  const mobileDiscover = read('src/mobile/components/MobileComicDiscoverView.tsx')
  const desktopMgr = read('src/renderer/src/components/ComicSourceManagerModal.tsx')
  const mobileMgr = read('src/mobile/components/MobileComicSourceManagerSheet.tsx')
  const reader = read('src/renderer/src/components/ComicReader.tsx')
  const globalCss = read('src/renderer/src/styles/global.css')
  const comicCss = read('src/renderer/src/styles/comic.css')
  const mobileCss = read('src/mobile/styles/mobile.css')
  const ipc = read('src/main/ipc.ts')
  const client = read('src/shared/comics/suwayomiClient.ts')
  const androidSvc = read('src/mobile/comics/androidSuwayomiService.ts')
  const mainSvc = read('src/main/comicRemoteService.ts')

  // Refresh: forceRefresh flows through every layer; a refresh keeps the page and selection
  assert.ok(ipc.includes('comicRemoteService.listSuwayomiServerSources(serverId, Boolean(forceRefresh))'), 'IPC passes forceRefresh through')
  assert.ok(mainSvc.includes('if (!forceRefresh && cached && Date.now() - cached.at < SUWAYOMI_SOURCES_TTL_MS)'), 'desktop cache honours forceRefresh')
  assert.ok(androidSvc.includes('if (!forceRefresh && cached && Date.now() - cached.at < SOURCES_TTL_MS)'), 'Android cache honours forceRefresh')
  assert.ok(androidSvc.includes('listAndroidSuwayomiServerSources(') && androidSvc.includes('forceRefresh = false'), 'Android list path accepts forceRefresh')
  assert.ok(mainSvc.includes('formatSuwayomiSourceLabel(source)') && androidSvc.includes('formatSuwayomiSourceLabel(source)'), 'both backends report language-free source labels')
  for (const [name, src] of [['ComicSuwayomiPanel.tsx', desktopPanel], ['MobileComicSuwayomiPanel.tsx', mobilePanel]]) {
    assert.ok(src.includes('listSuwayomiServerSources(server.id, true)'), `${name} refreshes sub-sources with forceRefresh`)
    assert.ok(src.includes('setSourcesVersion((v) => v + 1)') && src.includes('sourcesVersion, retryNonce'), `${name} runs browse/search once per refresh via sourcesVersion`)
    assert.ok(!src.includes('disabled={subLoading || loading') && src.includes('disabled={subLoading}'), `${name} keeps the selector and tabs usable while loading`)
    assert.ok(src.includes('(subLoading || loading) && items.length === 0'), `${name} renders skeleton cards while loading`)
    assert.ok(src.includes('!subLoading && !loading && subSources.length > 0 && items.length === 0 && !error'), `${name} guards the empty state`)
    assert.ok(src.includes('changePage(page + 1)') && src.includes('scrollTo({ top: 0, behavior: \'smooth\' })'), `${name} scrolls to the top on page change`)
    assert.ok(src.includes('isSuwayomiAggregateSelector(activeSub)') && src.includes('showBadge &&'), `${name} shows the source badge only in aggregate mode`)
    assert.ok(src.includes('runThumbnailQueue(') && src.includes('mergeThumbnailCache('), `${name} loads covers through the bounded queue`)
  }
  assert.ok(desktopPanel.includes('comic-discover-page-num') && mobilePanel.includes('m-discover-page-num'), 'page number is rendered on both platforms')
  assert.ok(mobilePanel.includes('m-discover-skeleton-card') && desktopPanel.includes('comic-discover-skeleton-card'), 'skeleton cards match each discover view')
  assert.ok(mobilePanel.includes('className="m-suwayomi-panel"') && mobileCss.includes('.m-suwayomi-panel .m-opds-status'), 'mobile panel has its own spacing')

  // Discover views: clear button resets OPDS search, stale previews are discarded, reload selects custom sources, badge only in all-sources mode
  for (const [name, src] of [['ComicDiscoverView.tsx', desktopDiscover], ['MobileComicDiscoverView.tsx', mobileDiscover]]) {
    assert.match(src, /setSuwayomiSearchNonce\(\(n\) => n \+ 1\)\n\s*setOpdsSearchQuery\(''\)\n\s*setOpdsSearchNonce\(\(n\) => n \+ 1\)/, `${name} clears OPDS search with the clear button`)
    assert.ok(src.includes('const previewSeqRef = useRef(0)') && src.includes('if (seq !== previewSeqRef.current) return'), `${name} discards stale preview responses`)
    assert.ok(!src.includes('setPreviewItem(null)') || src.includes('const closePreview'), `${name} closes previews through closePreview`)
    assert.ok(src.includes("allSummaries.some((s) => s.id === preferredTargetId && (s.supportsSearch || (s.browseTabs?.length ?? 0) > 0))"), `${name} selects a newly saved custom source`)
    assert.ok(src.includes('runThumbnailQueue([...tasks.values()]') && src.includes('thumbsRef'), `${name} loads covers through the bounded queue`)
  }
  assert.ok(desktopDiscover.includes('{selectedSourceId === ALL_SOURCES_VALUE && <span className="comic-discover-source-badge">'), 'desktop badge is limited to all-sources mode')
  assert.ok(mobileDiscover.includes('{selectedSourceId === ALL_SOURCES_VALUE && <span className="m-discover-source-badge">'), 'mobile badge is limited to all-sources mode')
  assert.ok(desktopMgr.includes('onChanged(res.imported[0]?.id ?? res.updated[0]?.id)') && mobileMgr.includes('onChanged(res.imported[0]?.id ?? res.updated[0]?.id)'), 'managers select the first imported custom source')

  // Connection count and chapter ordering
  assert.ok(client.includes("String(src.id) !== '0'") && client.includes('data.sources.totalCount ?? 0'), 'connection test excludes the Local source with a totalCount fallback')
  assert.ok(client.includes('ch.chapterNumber >= 0') && !client.includes('ch.chapterNumber > 0'), 'the prologue sorts as a numbered chapter')

  // SelectMenu and mobile search polish
  assert.ok(globalCss.includes('scroll-margin-top: 38px;'), 'select options clear the sticky search bar')
  assert.ok(globalCss.includes('.select-menu-search input[type="search"]::-webkit-search-cancel-button'), 'desktop search hides the native cancel button')
  assert.ok(mobileCss.includes('.m-search-box input[type="search"]::-webkit-search-cancel-button'), 'mobile search hides the native cancel button')
  assert.ok(comicCss.includes('.comic-discover-subbar .comic-discover-source-select .select-menu-list {\n  max-height: 360px;\n}'), 'large grouped lists have room to browse')

  // Reader: scrubber fades when idle and reappears on pointer, focus, or page changes
  assert.ok(reader.includes('scrubberIdleTimerRef') && reader.includes('}, 2400)'), 'scrubber auto-hides after 2400ms')
  assert.ok(reader.includes("className={`comic-bottom-scrubber${isScrubberShown ? '' : ' is-idle'}`}"), 'scrubber carries the idle class')
  assert.ok(reader.includes('onMouseMove={handleStageMouseMove}') && reader.includes('<= 104'), 'pointer near the bottom reveals the scrubber')
  assert.ok(comicCss.includes('.comic-bottom-scrubber.is-idle') && comicCss.includes('.comic-bottom-scrubber:focus-within') && comicCss.includes('prefers-reduced-motion'), 'scrubber fade respects focus and motion preferences')
  for (const [name, src] of [['ComicSuwayomiPanel.tsx', desktopPanel], ['MobileComicSuwayomiPanel.tsx', mobilePanel]]) {
    assert.ok(src.includes('const sourcesSeqRef = useRef(0)') && src.includes('if (seq !== sourcesSeqRef.current) return'), `${name} guards sub-source fetches with a sequence`)
    assert.ok(src.includes('if (sourcesSeqRef.current === seq) sourcesSeqRef.current += 1'), `${name} invalidates only its own in-flight fetch on cleanup`)
    assert.ok(src.includes('setSubError(null)\n    setLoading(true)'), `${name} shows loading feedback while refreshing sub-sources`)
  }
  assert.ok(reader.includes('const isScrubberShown = !isCaptureActive && (scrubberVisible || scrubberPinned)'), 'scrubber hides during capture mode')
  assert.ok(reader.includes("if (prefs?.mode !== 'strip') revealScrubber()"), 'strip-mode scrolling does not keep revealing the scrubber')
  assert.ok(reader.includes('}, [scrubberDraft, scrubberPinned, revealScrubber])'), 'idle timer restarts when the pinned state changes')
  assert.ok(comicCss.includes('.comic-discover-page-num { display: inline-flex; align-items: center; gap: 4px;'), 'desktop page number aligns the spinner inline')
  assert.match(desktopDiscover, /<\/>\r?\n\s*\)\}\s*\{active && previewItem && \(/, 'desktop preview modal renders outside the Suwayomi/OPDS fallback branch')
  assert.ok(
    desktopDiscover.includes('previewData?.coverUrl ? thumbs[`${previewItem.sourceId}\\0${previewData.coverUrl}`] : undefined'),
    'desktop previewThumb prefers previewData coverUrl and falls back to previewItem coverUrl'
  )
})

test('selectProxyRoute skips unsupported schemes and explicit LAN connects directly', async () => {
  const server = await createModuleLoader()
  try {
    const { selectProxyRoute, createSiteConnection } = await server.ssrLoadModule('/src/main/sites/siteConnection.ts')
    assert.equal(selectProxyRoute(''), 'DIRECT')
    assert.equal(selectProxyRoute('SOCKS5 127.0.0.1:10808; DIRECT'), 'DIRECT')
    assert.equal(
      selectProxyRoute('SOCKS5 127.0.0.1:10808; PROXY 127.0.0.1:7890; DIRECT'),
      'PROXY 127.0.0.1:7890'
    )
    assert.equal(selectProxyRoute('SOCKS5 127.0.0.1:10808'), 'SOCKS5 127.0.0.1:10808')

    let proxyCalled = false
    const lanUrl = new URL('http://192.168.1.10:4567/api/graphql')
    const getConn = createSiteConnection(
      lanUrl,
      async () => {
        proxyCalled = true
        return 'PROXY 127.0.0.1:7890'
      },
      true
    )
    const reqOpts = await getConn(lanUrl, AbortSignal.timeout(5_000))
    assert.equal(proxyCalled, false, 'explicit LAN connection bypasses resolveProxy')
    assert.equal(reqOpts.agent?.constructor?.name, 'Agent', 'explicit LAN uses direct http.Agent instead of HttpsProxyAgent')
  } finally {
    await server.close()
  }
})

test('Comic discover tab stays mounted across tab switches and comic UI avoids parenthetical hints', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const bookshelf = read('src/renderer/src/components/Bookshelf.tsx')
  const mobileApp = read('src/mobile/MobileApp.tsx')
  const desktopDiscover = read('src/renderer/src/components/ComicDiscoverView.tsx')
  const mobileDiscover = read('src/mobile/components/MobileComicDiscoverView.tsx')

  for (const [name, src] of [['Bookshelf.tsx', bookshelf], ['MobileApp.tsx', mobileApp]]) {
    assert.ok(src.includes('discoverMounted'), `${name} tracks discoverMounted`)
    assert.ok(src.includes("display: 'none'"), `${name} hides discover view instead of unmounting`)
    assert.ok(src.includes('externalOpdsLibraries={opdsLibraries}'), `${name} syncs OPDS libraries into mounted discover view`)
    assert.ok(src.includes('discoverScrollTopRef'), `${name} preserves discover scroll position`)
  }
  assert.ok(bookshelf.includes('active={isDiscover}'), 'Bookshelf passes active state to ComicDiscoverView')
  assert.ok(mobileApp.includes("active={homeTab === 'discover'}"), 'MobileApp passes active state to MobileComicDiscoverView')
  assert.ok(desktopDiscover.includes('{active && previewItem && (') && desktopDiscover.includes('open={active && managerOpen}'), 'Desktop discover gates modals on active')
  assert.ok(
    mobileDiscover.includes('open={active && previewItem !== null}') &&
      mobileDiscover.includes('open={active && managerOpen}') &&
      mobileDiscover.includes('if (!active || (!previewItem && !managerOpen)) return'),
    'Mobile discover gates bottom sheets and back handler on active'
  )

  const noFullWidthParenFiles = [
    'src/renderer/src/components/ComicDiscoverView.tsx',
    'src/mobile/components/MobileComicDiscoverView.tsx',
    'src/renderer/src/components/ComicSuwayomiPanel.tsx',
    'src/mobile/components/MobileComicSuwayomiPanel.tsx',
    'src/renderer/src/components/ComicOpdsInlinePanel.tsx',
    'src/mobile/components/MobileComicOpdsInlinePanel.tsx',
    'src/renderer/src/components/ComicSourceManagerModal.tsx',
    'src/mobile/components/MobileComicSourceManagerSheet.tsx',
    'src/renderer/src/components/ComicOnlineModals.tsx',
    'src/mobile/components/MobileComicOnlineSheets.tsx',
    'src/renderer/src/components/OpdsBrowserModal.tsx',
    'src/mobile/components/MobileOpdsBrowserSheet.tsx',
    'src/renderer/src/components/ComicReader.tsx'
  ]
  for (const rel of noFullWidthParenFiles) {
    assert.doesNotMatch(read(rel), /[（）]/, `${rel} must not contain full-width parenthetical hints`)
  }
  for (const rel of ['src/shared/comics/suwayomiClient.ts', 'src/shared/comics/builtinSources.ts']) {
    assert.doesNotMatch(read(rel), /\(Basic/, `${rel} must not contain (Basic parenthetical labels`)
  }
})

test('Import UIs expose 查看教程 buttons opening official tutorial URLs', () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
  const docsLinks = read('src/shared/docsLinks.ts')
  assert.ok(docsLinks.includes("https://moonbeamapp.app/docs"))
  assert.ok(docsLinks.includes('/usage-tutorial'))
  assert.ok(docsLinks.includes('/docsite'))
  assert.ok(docsLinks.includes('/comics'))

  for (const rel of [
    'src/renderer/src/components/BookshelfControls.tsx',
    'src/mobile/components/MobileBookshelf.tsx',
    'src/renderer/src/components/ComicSourceManagerModal.tsx',
    'src/mobile/components/MobileComicSourceManagerSheet.tsx',
    'src/renderer/src/components/ComicOnlineModals.tsx',
    'src/mobile/components/MobileComicOnlineSheets.tsx'
  ]) {
    const src = read(rel)
    assert.ok(src.includes('查看教程'), `${rel} renders 查看教程`)
    assert.ok(src.includes('window.api.openExternal('), `${rel} opens tutorial externally`)
  }
})
