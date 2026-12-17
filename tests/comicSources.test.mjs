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

test('builtin:opds-pse parses Komga Atom XML, expands {pageNumber} template 1..count, and sends Basic auth', async () => {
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
        'https://komga.example.com/opds/v1.2/books/101/pages/1',
        'https://komga.example.com/opds/v1.2/books/101/pages/2',
        'https://komga.example.com/opds/v1.2/books/101/pages/3'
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
    if (req.url === '/opds/books/1/pages/1') {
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
      `${originSrv.origin}/opds/books/1/pages/1`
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
  for (const hdr of ['"referer"', '"user-agent"', '"accept"', '"authorization"', '"cookie"']) {
    assert.ok(whitelistBlock[1].includes(hdr), `Whitelist must include ${hdr}`)
  }
  assert.equal((whitelistBlock[1].match(/to\s+"/g) ?? []).length, 5, 'Whitelist must remain strictly 5 headers')
  assert.match(siteHttpKt, /MAX_COMIC_PAGE_BYTES\s*=\s*30\s*\*\s*1024\s*\*\s*1024/)
  assert.match(
    siteHttpKt,
    /fun fetchBytesWithHeaders[\s\S]*?originKey\(next\)\s*!=\s*originKey\(current\)[\s\S]*?activeHeaders\.remove\("Authorization"\)[\s\S]*?activeHeaders\.remove\("Cookie"\)[\s\S]*?activeEtag\s*=\s*null/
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
  assert.match(comicArchiveKt, /buildRemoteAssetHeaders[\s\S]*?!sameOrigin\s*&&\s*\(lower\s*==\s*"authorization"\s*\|\|\s*lower\s*==\s*"cookie"\)/)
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



