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
