import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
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
            export const app = { getVersion: () => '1.0.9', getAppPath: () => process.cwd(), getPath: () => '' };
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

  // 2. SiteHttpClient.kt: 5-header whitelist, 30MB cap, and cross-origin redirect stripping
  const whitelistBlock = siteHttpKt.match(/SAFE_HEADER_WHITELIST\s*=\s*mapOf\(([\s\S]*?)\)/)
  assert.ok(whitelistBlock, 'SAFE_HEADER_WHITELIST must exist in SiteHttpClient.kt')
  for (const hdr of ['"referer"', '"user-agent"', '"accept"', '"authorization"', '"cookie"', '"x-api-key"']) {
    assert.ok(whitelistBlock[1].includes(hdr), `Whitelist must include ${hdr}`)
  }
  assert.equal((whitelistBlock[1].match(/to\s+"/g) ?? []).length, 6, 'Whitelist must remain strictly 6 headers')
  assert.match(siteHttpKt, /MAX_COMIC_PAGE_BYTES\s*=\s*30\s*\*\s*1024\s*\*\s*1024/)
  assert.match(
    siteHttpKt,
    /fun fetchBytesWithHeaders[\s\S]*?originKey\(next\)\s*!=\s*originKey\(current\)[\s\S]*?activeHeaders\.remove\("Authorization"\)[\s\S]*?activeHeaders\.remove\("Cookie"\)[\s\S]*?activeHeaders\.remove\("X-API-Key"\)[\s\S]*?activeEtag\s*=\s*null/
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

test('Stage 2 final: createComicRateLimiter spaces slots, cancels cleanly, and wrapContextWithRateLimit throttles fetches', async () => {
  const server = await createModuleLoader()
  try {
    const { createComicRateLimiter, createComicSourceContext, wrapContextWithRateLimit } = await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')
    const limiter = createComicRateLimiter(80)
    const stamps = []
    await Promise.all([0, 1, 2].map(() => limiter.acquire().then(() => stamps.push(Date.now()))))
    stamps.sort((a, b) => a - b)
    assert.ok(stamps[1] - stamps[0] >= 75, `second slot gap ${stamps[1] - stamps[0]}ms`)
    assert.ok(stamps[2] - stamps[1] >= 75, `third slot gap ${stamps[2] - stamps[1]}ms`)

    const ac = new AbortController()
    const pending = limiter.acquire(ac.signal)
    ac.abort()
    await assert.rejects(pending, (err) => err.code === 'ECANCELED')
    const resumed = Date.now()
    await limiter.acquire()
    assert.ok(Date.now() - resumed < 1000, 'cancelled waiter must not stall later callers')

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
          hits.push(Date.now())
          return { status: 200, url: req.url, headers: {}, bodyText: '{"ok":true}' }
        }
      },
      getAuth: () => ({ cookie: 'c=1' })
    })
    assert.equal(wrapContextWithRateLimit(baseCtx, 0), baseCtx)
    const limited = wrapContextWithRateLimit(baseCtx, 80)
    assert.equal(limited.platform, baseCtx.platform)
    assert.deepEqual(limited.getAuth('x'), { cookie: 'c=1' })
    const [a, b] = await Promise.all([
      limited.fetchJson('https://h.example/1.json'),
      limited.fetchText('https://h.example/2.json')
    ])
    assert.equal(a.data.ok, true)
    assert.equal(b.text, '{"ok":true}')
    hits.sort((x, y) => x - y)
    assert.ok(hits[1] - hits[0] >= 75, `fetch gap ${hits[1] - hits[0]}ms`)
  } finally {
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
  for (const label of ['选择文件…', '添加漫画…', '粘贴链接…', '浏览漫画源', '本地漫画目录…', '漫画网址…', 'OPDS 书库…']) {
    assert.ok(shelfControls.includes(label), `desktop Bookshelf keeps ${label}`)
  }
  assert.ok(shelfControls.includes('className="shelf-add-choice"'), 'desktop Bookshelf keeps shelf-add-choice rows')
  assert.ok(shelfControlsCss.includes('width: min(216px, calc(100vw - 24px));') && shelfControlsCss.includes('padding: 6px;'), 'desktop add panel is back to 216px / 6px padding')
  assert.ok(mobileBookshelf.includes('CBZ') && mobileBookshelf.includes('PDF / MD / EPUB / DOCX / TXT / CBZ'), 'mobile local file option lists CBZ')
  assert.ok(mobileBookshelf.includes('m-import-options') && mobileBookshelf.includes('m-import-option-icon') && mobileBookshelf.includes('m-import-option-text'), 'mobile keeps the original vertical import list')
  assert.match(mobileCss, /\.m-import-options \{\s*display: flex;\s*flex-direction: column;\s*gap: 10px;\s*\}/, 'mobile import list CSS is the original single column')
  assert.ok(mobileBookshelf.includes('remoteComicNewCount'), 'Stage 2 remote new-count badge stays on mobile cards')

  // Online comic import: original form structure with SelectMenu / MobileSelect
  assert.ok(desktopModals.includes('<label htmlFor="comic-import-url-input">漫画地址（URL）</label>'), 'desktop keeps the URL label')
  assert.ok(desktopModals.includes('<SelectMenu') && desktopModals.includes('comic-source-select'), 'desktop keeps the SelectMenu source picker')
  assert.ok(desktopModals.includes('disabled={importing || savingAuth}') && desktopModals.includes('导入漫画'), 'desktop keeps busy guards and the original submit label')
  assert.ok(mobileSheets.includes('<MobileSelect') && mobileSheets.includes('sourceSelectGroups'), 'mobile keeps the MobileSelect source picker')
  assert.ok(mobileSheets.includes('导入漫画') && mobileSheets.includes('漫画地址（URL）'), 'mobile keeps the original labels')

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

  assert.ok(shelf.includes('onBrowseOpds') && shelf.includes('OPDS 书库…') && shelf.includes('<Library />'), 'desktop + comic sub-menu lists the OPDS library action')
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

  assert.ok(mobileBookshelf.includes('onOpenOpdsBrowser') && mobileBookshelf.includes('OPDS 书库') && mobileBookshelf.includes('添加漫画'), 'mobile unified comic chooser lists OPDS library action')
  assert.ok(mobileApp.includes('MobileOpdsBrowserSheet') && mobileApp.includes('opdsBrowserOpen') && mobileApp.includes("setOpdsModalState({ open: true, mode: 'add', libraryId: null })"), 'MobileApp renders the OPDS browser and opens it in add mode from + chooser')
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

test('Native MangaDex source, JSON/JS custom rule compilers, store & service discovery/search/preview, and UI wiring', async () => {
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
    const { mangadexSource, pickMangaDexLocalizedText, parseMangaDexUuid, parseMangaDexMangaList } =
      await server.ssrLoadModule('/src/shared/comics/mangadexSource.ts')
    const { compileCustomComicSource, parseComicSourceImportText, validateCustomComicSourceInput } =
      await server.ssrLoadModule('/src/shared/comics/customSourceCompiler.ts')
    const { createComicSourceContext, listComicSourceSummaries } =
      await server.ssrLoadModule('/src/shared/comics/sourceRegistry.ts')
    const { nodeSitePlatform } = await server.ssrLoadModule('/src/main/sites/nodeSitePlatform.ts')

    // 1. MangaDex pure helpers + mocked HTTP
    assert.equal(pickMangaDexLocalizedText({ en: 'Hero', zh: '英雄' }), '英雄')
    assert.equal(
      parseMangaDexUuid('https://mangadex.org/title/a1c7c817-4e59-43b7-9365-09675a149a6f/one-piece'),
      'a1c7c817-4e59-43b7-9365-09675a149a6f'
    )
    assert.equal(parseMangaDexUuid('https://example.com/title/a1c7c817-4e59-43b7-9365-09675a149a6f'), null)
    assert.equal(mangadexSource.match('https://mangadex.org/title/a1c7c817-4e59-43b7-9365-09675a149a6f/demo', null), true)
    assert.equal(mangadexSource.match('https://example.com/comic/1', null), false)

    const sampleList = {
      result: 'ok',
      total: 30,
      offset: 0,
      limit: 24,
      data: [
        {
          id: 'a1c7c817-4e59-43b7-9365-09675a149a6f',
          attributes: { title: { en: 'Sample Manga', zh: '示例漫画' }, status: 'ongoing', year: 2024 },
          relationships: [
            { type: 'cover_art', attributes: { fileName: 'cover.jpg' } },
            { type: 'author', attributes: { name: 'Author A' } }
          ]
        }
      ]
    }
    const parsedList = parseMangaDexMangaList(sampleList, 1, { query: '示例' })
    assert.equal(parsedList.items.length, 1)
    assert.equal(parsedList.items[0].title, '示例漫画')
    assert.equal(parsedList.items[0].author, 'Author A')
    assert.equal(parsedList.items[0].coverUrl, 'https://uploads.mangadex.org/covers/a1c7c817-4e59-43b7-9365-09675a149a6f/cover.jpg.256.jpg')
    assert.equal(parsedList.hasNextPage, true)

    const mockMdCtx = createComicSourceContext({
      platform: nodeSitePlatform,
      http: {
        async request(req) {
          if (req.url.includes('/at-home/server/')) {
            return {
              status: 200,
              url: req.url,
              headers: { 'content-type': 'application/json' },
              bodyText: JSON.stringify({
                baseUrl: 'https://cdn.mangadex.org',
                chapter: { hash: 'h123', data: ['01.jpg', '02.png'] }
              })
            }
          }
          if (req.url.includes('/feed?')) {
            return {
              status: 200,
              url: req.url,
              headers: { 'content-type': 'application/json' },
              bodyText: JSON.stringify({
                total: 2,
                data: [
                  { id: '11111111-1111-1111-1111-111111111111', attributes: { chapter: '1', title: '开篇', translatedLanguage: 'zh', pages: 2 } },
                  { id: '22222222-2222-2222-2222-222222222222', attributes: { chapter: '2', translatedLanguage: 'zh', externalUrl: 'https://external.site/ch2', pages: 0 } }
                ]
              })
            }
          }
          if (req.url.includes('/manga/a1c7c817-4e59-43b7-9365-09675a149a6f')) {
            return {
              status: 200,
              url: req.url,
              headers: { 'content-type': 'application/json', etag: '"md-1"' },
              bodyText: JSON.stringify({
                data: sampleList.data[0]
              })
            }
          }
          return {
            status: 200,
            url: req.url,
            headers: { 'content-type': 'application/json' },
            bodyText: JSON.stringify(sampleList)
          }
        }
      }
    })

    const mdBrowse = await mangadexSource.browse('popular', 1, mockMdCtx)
    assert.equal(mdBrowse.items[0].title, '示例漫画')
    const mdSearch = await mangadexSource.search('示例', 1, mockMdCtx)
    assert.equal(mdSearch.items[0].sourceId, 'builtin:mangadex')
    const mdSeries = await mangadexSource.fetchSeries('https://mangadex.org/title/a1c7c817-4e59-43b7-9365-09675a149a6f', mockMdCtx)
    assert.equal(mdSeries.title, '示例漫画')
    assert.equal(mdSeries.chapters.length, 1, 'skips external-only zero-page chapters')
    const mdPages = await mangadexSource.fetchChapterPages(
      { id: 'c1', remoteId: '11111111-1111-1111-1111-111111111111', title: '第 1 话' },
      'https://mangadex.org/title/a1c7c817-4e59-43b7-9365-09675a149a6f',
      mockMdCtx
    )
    assert.deepEqual(
      mdPages.map((p) => p.url),
      ['https://cdn.mangadex.org/data/h123/01.jpg', 'https://cdn.mangadex.org/data/h123/02.png']
    )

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
    assert.ok(summaries.some((s) => s.id === 'builtin:mangadex' && s.supportsSearch))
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
  assert.ok(!desktopView.includes('<select') && desktopView.includes('SelectMenu') && desktopView.includes('SAMPLE_JSON_COMIC_SOURCE_TEMPLATE'), 'Desktop ComicDiscoverView uses SelectMenu and template helper')
  assert.ok(desktopView.includes('segmented-control') && desktopView.includes('mb-switch') && desktopView.includes('onImportComicFolder'), 'Desktop ComicDiscoverView uses MoonBeam segmented controls, switch, and unified quick actions')
  assert.ok(!desktopView.includes('（聚合搜索）') && !desktopView.includes('（内置）') && !desktopView.includes('（在线看）'), 'Desktop ComicDiscoverView avoids verbose parenthetical labels')
  assert.ok(mobileApp.includes("'shelf' | 'discover' | 'calendar' | 'settings'") && mobileApp.includes('<MobileComicDiscoverView'), 'MobileApp adds discover tab and view')
  assert.ok(!mobileView.includes('<select') && mobileView.includes('MobileSelect') && mobileView.includes('registerMobileBackHandler'), 'MobileComicDiscoverView uses MobileSelect and hardware back handler')
  assert.ok(mobileView.includes('m-segmented') && mobileView.includes('m-switch') && mobileView.includes('onImportComicFolder'), 'MobileComicDiscoverView uses mobile segmented controls, switch, and unified quick actions')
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
