import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import zlib from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
)

async function createVite(extra = {}) {
  return createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null },
    ...extra
  })
}

async function withArchive(prefix, fn, viteExtra) {
  const vite = await createVite(viteExtra)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const archive = path.join(root, 'library')
  fs.mkdirSync(path.join(archive, 'files'), { recursive: true })
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    db = new LibraryDatabase(path.join(archive, 'library.db'), archive)
    return await fn({ vite, root, archive, db })
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function mockHttpsRoutes(t, handler) {
  t.mock.method(https, 'request', (url, opts, respond) => {
    const req = new EventEmitter()
    req.end = () => {
      const res = handler(url, opts, req)
      if (!res) return
      if (res.error) { req.emit('error', res.error); return }
      const body = res.body == null ? [] : [Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body)]
      respond(Object.assign(Readable.from(body), { statusCode: res.status ?? 200, headers: res.headers ?? {} }))
    }
    return req
  })
}

const ELECTRON_STUB_PLUGIN = {
  name: 'test-electron-stub',
  enforce: 'pre',
  resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
  load(id) {
    return id === '\0test-electron'
      ? 'export const app = { getAppPath: () => process.cwd() }; export const safeStorage = { isEncryptionAvailable: () => false }'
      : null
  }
}

test('DocSite UI: Bookshelf labels and site-session wiring', async () => {
  const { parseHTML } = await import('linkedom')
  const vite = await createVite({
    esbuild: { jsx: 'automatic' },
    plugins: [{
      name: 'omit-pdf-cover',
      enforce: 'pre',
      resolveId(id) { return id === '../engine/bookCover' ? '\0book-cover' : null },
      load(id) { return id === '\0book-cover' ? 'export const getPdfCover = () => null' : null }
    }]
  })
  try {
    const { Bookshelf } = await vite.ssrLoadModule('/src/renderer/src/components/Bookshelf.tsx')
    const site = { id: 'opened', title: 'Guide', format: 'html', lastOpenedAt: 1, pageCount: 4, readyCount: 4, readPages: 1, openPageTitle: '快速上手' }
    const { document } = parseHTML(renderToStaticMarkup(createElement(Bookshelf, {
      view: 'all', docs: [], filters: { format: 'all', sort: 'recent' }, syncingSites: new Set(),
      sites: [site, { ...site, id: 'unread', title: 'Reference', lastOpenedAt: null, readPages: 0, openPageTitle: null }]
    })))
    assert.deepEqual([...document.querySelectorAll('.book-card-format')].map(el => el.textContent.trim()), ['DocSite', 'DocSite'])
    assert.deepEqual([...document.querySelectorAll('.book-card-progress')].map(el => el.textContent), ['已阅读 25%', '已阅读 0%'])
    assert.equal(document.querySelector('.shelf-continue-meta').textContent, 'DocSite·已读 1/4 页·上次：快速上手')

    const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
    const drawerSrc = fs.readFileSync(path.resolve('src/renderer/src/components/RightDrawer.tsx'), 'utf8')
    const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
    assert.ok(appSrc.includes('key={activeDoc.siteId ? `site:${activeDoc.siteId}` : activeDoc.id}'))
    assert.ok(appSrc.includes('onJumpToEvidence={handleJumpToEvidence}'))
    assert.ok(drawerSrc.includes("const scopeOwner: ShelfOwner = isSiteMode ? 'site' : 'document'"))
    assert.ok(flowSrc.includes('computeViewportChunkIndex') && flowSrc.includes('locateEvidenceInSections'))
  } finally {
    await vite.close()
  }
})

test('DocSite Sphinx: HTTP import, retry, offline survival, atomic resync, metadata and deletion', async t => {
  await withArchive('mb-sphinx-', async ({ vite, root, archive, db }) => {
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const sourceDir = path.join(root, 'sphinx')
    fs.cpSync(new URL('./fixtures/sphinx', import.meta.url), sourceDir, { recursive: true })
    let failGuide = true, version = 1
    mockHttpsRoutes(t, (url, opts) => {
      if (url.hostname !== 'sphinx.example' || !url.pathname.startsWith('/docs/')) return { status: 404 }
      const rel = url.pathname.slice('/docs/'.length) || 'index.html'
      if (failGuide && opts.method !== 'HEAD' && rel === 'guide/index.html') return { status: 500 }
      const file = path.join(sourceDir, rel)
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { status: 404 }
      const mime = rel.endsWith('.svg') ? 'image/svg+xml' : rel.endsWith('.js') ? 'application/javascript' : 'text/html'
      return { headers: { 'content-type': mime, etag: `"v${version}-${rel}"` }, body: fs.readFileSync(file) }
    })

    // Failed initial import reserves IDs; retry succeeds with the same page IDs.
    await assert.rejects(importDocSite(httpSiteSource('https://sphinx.example/docs/'), archive, db), /500/)
    const [pending] = db.listDocSites()
    const reserved = db.listSitePages(pending.id).map(p => p.id)
    failGuide = false

    const siteId = await importDocSite(httpSiteSource('https://sphinx.example/docs/'), archive, db)
    assert.equal(siteId, pending.id)
    assert.deepEqual(db.listSitePages(siteId).map(p => p.id), reserved)

    const pages = db.listSitePages(siteId)
    const home = db.getDocument(pages.find(p => p.path === 'index.html').id)
    const guide = db.getDocument(pages.find(p => p.path === 'guide/index.html').id)
    const homeHtml = fs.readFileSync(path.join(archive, home.filePath), 'utf8')
    assert.ok(homeHtml.includes(`moonbeam-doc://${guide.id}#site-anchor-api.connect`))
    assert.ok(homeHtml.includes('moonbeam-asset://'))

    // Personal metadata & notes survive incremental resync.
    db.renameDocument(siteId, 'My Sphinx', 'site')
    db.setDocumentFavorite(siteId, true, 'site')
    const note = db.createNote({ docId: guide.id, contentMd: 'Keep me' })

    const guideSrc = path.join(sourceDir, 'guide/index.html')
    fs.writeFileSync(guideSrc, fs.readFileSync(guideSrc, 'utf8').replace('</main>', '<p>Updated v2</p></main>'))
    version = 2
    await resyncDocSite(siteId, archive, db)
    assert.equal(db.listDocSites(siteId)[0].title, 'My Sphinx')
    assert.equal(db.listDocSites(siteId)[0].isFavorite, true)
    assert.equal(db.listNotes(guide.id).some(n => n.id === note.id), true)
    assert.ok(fs.readFileSync(path.join(archive, db.getDocument(guide.id).filePath), 'utf8').includes('Updated v2'))

    // Removing source does not break offline archive; deleteSite cleans site files only.
    fs.rmSync(sourceDir, { recursive: true, force: true })
    assert.ok(fs.existsSync(path.join(archive, db.getDocument(home.id).filePath)))
    const other = db.insertDocument({ id: 'keep-other', title: 'Other', format: 'md', filePath: 'files/other.md', fileHash: 'o1' })
    fs.writeFileSync(path.join(archive, 'files/other.md'), '# keep')
    db.deleteSite(siteId)
    assert.deepEqual(db.listDocSites(), [])
    assert.ok(db.getDocument(other.id) && fs.existsSync(path.join(archive, 'files/other.md')))
  })
})

test('DocSite HTTP: transport decoding, zip-bomb guard, 429 retry, SSRF scope, and cancel cleanup', async t => {
  let rateLimitedOnce = true
  mockHttpsRoutes(t, (url, opts) => {
    if (url.hostname === 'docs.example' && url.pathname === '/v1/index.html') {
      if (rateLimitedOnce) {
        rateLimitedOnce = false
        return { status: 429, headers: { 'retry-after': '0' } }
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', etag: '"gz1"' },
        body: zlib.gzipSync(Buffer.from('<h1>Compressed</h1>'))
      }
    }
    if (url.hostname === 'docs.example' && url.pathname === '/v1/br.html') {
      return {
        status: 200,
        headers: { 'content-type': 'text/html', 'content-encoding': 'br' },
        body: zlib.brotliCompressSync(Buffer.from('<h1>Brotli</h1>'))
      }
    }
    if (url.hostname === 'docs.example' && url.pathname === '/v1/bomb.png') {
      const huge = zlib.gzipSync(Buffer.alloc(9 * 1024 * 1024))
      return {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-encoding': 'gzip', 'content-length': String(huge.length) },
        body: huge
      }
    }
    if (url.hostname === 'docs.example' && url.pathname === '/v1/redir.html') {
      return { status: 302, headers: { location: 'https://evil.example/steal.html' } }
    }
    if (url.hostname === 'cancel.example') {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return {
          status: 200,
          headers: { 'content-type': 'text/html', etag: '"c0"' },
          body: '<html><head><title>C</title><meta name="generator" content="Sphinx"></head><body><div role="main"><h1>Home</h1><a href="p1.html">P1</a></div><div class="sphinxsidebar"><ul><li><a href="index.html">Home</a></li><li><a href="p1.html">P1</a></li></ul></div></body></html>'
        }
      }
      if (url.pathname === '/searchindex.js') {
        return { status: 200, headers: { 'content-type': 'application/javascript' }, body: 'Search.setIndex({"docnames":["index","p1"],"titles":["Home","P1"]})' }
      }
      return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><head><title>P1</title></head><body><div role="main"><h1>P1</h1></div></body></html>' }
    }
    return { status: 404, headers: {} }
  })

  await withArchive('mb-http-', async ({ vite, archive, db }) => {
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { checkSiteHostSafety } = await vite.ssrLoadModule('/src/main/sites/siteConnection.ts')

    const src = httpSiteSource('https://docs.example/v1/')
    assert.equal((await src.read('index.html')).bytes.toString('utf8'), '<h1>Compressed</h1>')
    assert.equal((await src.read('br.html')).bytes.toString('utf8'), '<h1>Brotli</h1>')
    await assert.rejects(src.originImages.read('https://docs.example/v1/bomb.png'), /过大/)
    await assert.rejects(src.read('redir.html'), /跨站|范围|redirect|origin/i)
    assert.equal(await checkSiteHostSafety(new URL('http://127.0.0.1/')), false)

    // Cancelled import cleans partial archive
    const ac = new AbortController()
    await assert.rejects(
      importDocSite(httpSiteSource('https://cancel.example/'), archive, db, undefined, () => ac.abort(), ac.signal),
      /取消|abort/i
    )
    assert.deepEqual(db.listDocSites(), [])
  })
})

test('DocSite lazy image cache: read-through caching, offline replay, full cache, and resync pruning', async t => {
  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')
  const dataPng = `data:image/png;base64,${PNG_1X1.toString('base64')}`
  let guideEtag = '"g-v1"'
  let offline = false
  const assetCalls = []
  let guideHtml = `<html lang="en"><head><title>Guide</title><meta name="generator" content="CustomLazy"></head><body>
    <article><h1>Guide</h1>
      <img src="${dataPng}" alt="Inline">
      <img src="images/diagram.png" alt="Diagram">
      <img src="https://badges.example/ok.svg" alt="Badge">
      <img src="https://badges.example/missing.png" alt="Missing">
    </article></body></html>`
  const homeHtml = `<html lang="en"><head><title>Home</title><meta name="generator" content="CustomLazy"></head><body><article><h1>Home</h1></article></body></html>`
  const sitemapXml = `<urlset><url><loc>https://lazy.example/v1/</loc></url><url><loc>https://lazy.example/v1/guide</loc></url></urlset>`

  mockHttpsRoutes(t, (url, opts) => {
    if (url.hostname === 'badges.example' || url.pathname.endsWith('.png')) assetCalls.push(url.href)
    if (offline) return { error: Object.assign(new Error('offline'), { code: 'ENOTFOUND' }) }
    if (url.href === 'https://lazy.example/v1/' || url.href === 'https://lazy.example/v1/index.html') {
      if (opts.headers['If-None-Match'] === '"h-v1"') return { status: 304 }
      return { headers: { 'content-type': 'text/html', etag: '"h-v1"' }, body: homeHtml }
    }
    if (url.href === 'https://lazy.example/sitemap.xml') {
      return { headers: { 'content-type': 'text/xml' }, body: sitemapXml }
    }
    if (url.href === 'https://lazy.example/v1/guide') {
      if (opts.headers['If-None-Match'] === guideEtag) return { status: 304 }
      return { headers: { 'content-type': 'text/html', etag: guideEtag }, body: guideHtml }
    }
    if (url.href === 'https://lazy.example/v1/images/diagram.png') {
      return { headers: { 'content-type': 'image/png', etag: '"d1"' }, body: PNG_1X1 }
    }
    if (url.href === 'https://badges.example/ok.svg') {
      return { headers: { 'content-type': 'image/svg+xml', etag: '"s1"' }, body: svgBytes }
    }
    return { status: 404 }
  })

  await withArchive('mb-lazy-', async ({ vite, archive, db }) => {
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { SiteAssetCacheManager } = await vite.ssrLoadModule('/src/main/sites/siteAssetCache.ts')

    const profile = {
      id: 'custom-lazy', name: 'CustomLazy', marker: 'meta[name="generator"][content="CustomLazy"]', body: 'article', adapter: 'adapters/lazy.js',
      adapterCode: `exports.readSite = async ({ source, checkCancel }) => {
        const urls = await host.readSitemapUrls(source, checkCancel);
        const paths = new Set(['index.html', ...(urls || []).map(u => host.pageKey(source.resolve('index.html', u)?.relative || 'index.html'))]);
        return { source, entryPath: 'index.html', paths, readPage: (k, prev) => source.read(k, prev) };
      }`
    }
    const siteId = await importDocSite(httpSiteSource('https://lazy.example/v1/'), archive, db, undefined, undefined, undefined, { lazyAssets: true, profiles: [profile] })
    assert.deepEqual(assetCalls, [])
    assert.equal(db.listDocSites(siteId)[0].pendingAssetCount, 3)

    const guideDoc = db.getDocument(db.listSitePages(siteId).find(p => p.path === 'guide').id)
    const cacheUrls = [...fs.readFileSync(path.join(archive, guideDoc.filePath), 'utf8').matchAll(/moonbeam-asset:\/\/files\/site-[^/]+-assets\/([a-f0-9]+\.cache)/g)].map(m => m[1])
    assert.equal(cacheUrls.length, 3)

    const assetDir = path.join(archive, 'files', `site-${siteId}-assets`)
    const cacheMgr = new SiteAssetCacheManager(db, archive)
    assert.equal(await cacheMgr.serveSiteAsset(siteId, 'deadbeefdeadbeefdeadbeefdeadbeef.cache', path.join(assetDir, 'deadbeefdeadbeefdeadbeefdeadbeef.cache')), null)

    const first = await cacheMgr.serveSiteAsset(siteId, cacheUrls[0], path.join(assetDir, cacheUrls[0]))
    assert.equal(first.mime, 'image/png')
    assert.deepEqual(first.bytes, PNG_1X1)
    assert.equal(assetCalls.length, 1)

    offline = true
    assert.deepEqual((await cacheMgr.serveSiteAsset(siteId, cacheUrls[0], path.join(assetDir, cacheUrls[0]))).bytes, PNG_1X1)
    assert.equal(assetCalls.length, 1)

    offline = false
    const full = await cacheMgr.cacheSiteAssets(siteId)
    assert.equal(full.cached, 1)
    assert.equal(full.failed, 1)
    assert.equal(full.site.pendingAssetCount, 0)

    assetCalls.length = 0
    guideEtag = '"g-v2"'
    guideHtml = guideHtml.replace('<img src="images/diagram.png" alt="Diagram">', '').replace('<img src="https://badges.example/missing.png" alt="Missing">', '')
    await resyncDocSite(siteId, archive, db, { profiles: [profile] })
    assert.deepEqual(assetCalls, [])
    assert.equal(fs.existsSync(path.join(assetDir, cacheUrls[0])), false)
    assert.equal(db.getSiteAsset(siteId, cacheUrls[0]), null)
  })
})

test('DocSite plugins: manifest validation, safe mode, JS adapter runtime, and sitemap SSRF guard', async t => {
  let evilSitemap = false
  mockHttpsRoutes(t, (url) => {
    if (url.href === 'https://idx.example/docs/') {
      return { headers: { 'content-type': 'text/html', etag: '"i0"' }, body: '<html><head><title>Idx</title><meta name="generator" content="IdxDocs"></head><body><article><h1>Idx</h1></article></body></html>' }
    }
    if (url.href === 'https://idx.example/sitemap.xml') {
      return { headers: { 'content-type': 'text/xml' }, body: `<sitemapindex><sitemap><loc>${evilSitemap ? 'https://evil.example/s.xml' : 'https://idx.example/s-sub.xml'}</loc></sitemap></sitemapindex>` }
    }
    if (url.href === 'https://idx.example/s-sub.xml') {
      return { headers: { 'content-type': 'text/xml' }, body: '<urlset><url><loc>https://idx.example/docs/</loc></url><url><loc>https://idx.example/docs/sub</loc></url></urlset>' }
    }
    if (url.href === 'https://idx.example/docs/sub') {
      return { headers: { 'content-type': 'text/html', etag: '"i1"' }, body: '<html><head><title>Sub</title><meta name="generator" content="IdxDocs"></head><body><article><h1>Sub</h1></article></body></html>' }
    }
    if (url.href === 'https://adapter.example/docs/' || url.href === 'https://adapter.example/docs/index.html') {
      return { headers: { 'content-type': 'text/html', etag: '"a0"' }, body: '<html><head><title>Home</title><meta name="generator" content="AdapterDocs"></head><body><main class="fallback-only"><h1>Home</h1><p>Fallback OK</p></main></body></html>' }
    }
    if (url.href === 'https://adapter.example/docs/guide/page.html') {
      return { headers: { 'content-type': 'text/html', etag: '"a1"' }, body: '<html><head><title>Guide</title><meta name="generator" content="AdapterDocs"><meta name="scope" content="v2"></head><body><article class="doc-main"><h1>Guide</h1><div class="vendor-tip evil-cls"><p>Tip</p></div></article></body></html>' }
    }
    if (url.href === 'https://adapter.example/docs/other.html') {
      return { headers: { 'content-type': 'text/html', etag: '"a2"' }, body: '<html><head><title>Old</title><meta name="generator" content="AdapterDocs"><meta name="scope" content="v1"></head><body><article class="doc-main"><h1>Old</h1></article></body></html>' }
    }
    return { status: 404 }
  })

  await withArchive('mb-plugins-', async ({ vite, root, archive, db }) => {
    const { validatePluginManifest, validateSiteProfile } = await vite.ssrLoadModule('/src/shared/plugins.ts')
    const { PluginManager } = await vite.ssrLoadModule('/src/main/pluginManager.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')

    // 1. Manifest & profile schema validation
    assert.equal(validatePluginManifest({ id: 'bad-perm', name: 'B', version: '1.0.0', permissions: [], siteProfiles: ['profiles/a.json'] }).ok, false)
    assert.equal(validatePluginManifest({ id: 'bad-path', name: 'B', version: '1.0.0', permissions: ['sites:profile'], siteProfiles: ['../a.json'] }).ok, false)
    assert.equal(validateSiteProfile({ id: 'sphinx', marker: 'meta', body: 'main', adapter: 'adapters/a.js' }).ok, false)
    assert.equal(validateSiteProfile({ id: 'no-adapter', marker: 'meta', body: 'main' }).ok, false)
    assert.equal(validateSiteProfile({ id: 'bad-tr', marker: 'meta', body: 'main', adapter: '../evil.js' }).ok, false)
    assert.equal(validateSiteProfile({ id: 'bad-ext', marker: 'meta', body: 'main', adapter: 'adapters/a.ts' }).ok, false)

    // 2. PluginManager install, toggle, safeMode & adapter loading
    const pluginsDir = path.join(root, 'plugins')
    const pkgOk = path.join(root, 'pkg-ok')
    const pkgBad = path.join(root, 'pkg-bad')
    fs.mkdirSync(path.join(pkgOk, 'profiles'), { recursive: true })
    fs.mkdirSync(path.join(pkgOk, 'adapters'), { recursive: true })
    fs.mkdirSync(path.join(pkgBad, 'profiles'), { recursive: true })

    const adapterProfile = { id: 'adapter-docs', name: 'AdapterDocs', marker: 'meta[name="generator"][content="AdapterDocs"]', body: 'article.doc-main', adapter: 'adapters/custom.js' }
    const manifestJson = { id: 'adapter-plugin', name: 'Adapter Plugin', version: '1.0.0', description: 'Test', author: 't', main: 'main.js', permissions: ['sites:profile'], siteProfiles: ['profiles/adapter.json'] }
    fs.writeFileSync(path.join(pkgBad, 'manifest.json'), JSON.stringify(manifestJson))
    fs.writeFileSync(path.join(pkgBad, 'main.js'), 'module.exports = {}')
    fs.writeFileSync(path.join(pkgBad, 'profiles/adapter.json'), JSON.stringify(adapterProfile))

    let safeMode = false
    const manager = new PluginManager(pluginsDir, { getPublicSettings: () => ({ pluginSafeMode: safeMode, pluginRegistryUrl: '' }) }, { streamChat: async () => {} })
    assert.throws(() => manager.installFromLocalDir(pkgBad), /adapter/)

    fs.writeFileSync(path.join(pkgOk, 'manifest.json'), JSON.stringify(manifestJson))
    fs.writeFileSync(path.join(pkgOk, 'main.js'), 'throw new Error("must not execute main.js on docsite load")')
    fs.writeFileSync(path.join(pkgOk, 'profiles/adapter.json'), JSON.stringify(adapterProfile))
    fs.writeFileSync(path.join(pkgOk, 'adapters/custom.js'), `
exports.readSite = async function readSite({ source }) {
  return {
    source,
    entryPath: 'index.html',
    mergeSidebar: true,
    paths: new Set(['index.html', 'guide/page.html', 'other.html']),
    fallbackBody: (doc) => doc.querySelector('main.fallback-only'),
    checkPageScope: (doc, rel) => rel === 'index.html' || doc.querySelector('meta[name="scope"]')?.getAttribute('content') === 'v2',
    readSidebar: () => [{ title: 'Home', path: 'index.html', children: [{ title: 'Guide', path: 'guide/page.html', children: [] }] }],
    transformBody: (body) => {
      for (const el of body.querySelectorAll('.vendor-tip')) el.classList.add('mb-callout', 'mb-callout-tip', 'untrusted-extra')
    }
  }
}`)
    manager.installFromLocalDir(pkgOk)
    const loaded = manager.listEnabledSiteProfiles()
    assert.equal(loaded.length, 1)
    assert.ok(loaded[0].adapterCode?.includes('exports.readSite'))
    manager.setEnabled('adapter-plugin', false)
    assert.deepEqual(manager.listEnabledSiteProfiles(), [])
    manager.setEnabled('adapter-plugin', true)
    safeMode = true
    assert.deepEqual(manager.listEnabledSiteProfiles(), [])
    safeMode = false

    // 3. Execute JS adapter end-to-end + sanitizer class whitelist
    const adId = await importDocSite(httpSiteSource('https://adapter.example/docs/'), archive, db, undefined, undefined, undefined, { profiles: loaded })
    const adPages = db.listSitePages(adId)
    assert.deepEqual(adPages.map(p => p.path), ['index.html', 'guide/page.html'])
    assert.ok(fs.readFileSync(path.join(archive, db.getDocument(adPages[0].id).filePath), 'utf8').includes('Fallback OK'))
    const guideHtml = fs.readFileSync(path.join(archive, db.getDocument(adPages[1].id).filePath), 'utf8')
    assert.ok(guideHtml.includes('class="mb-callout mb-callout-tip"'))
    assert.ok(!guideHtml.includes('evil-cls') && !guideHtml.includes('untrusted-extra'))

    // 4. Disabled-plugin protection + host.readSitemapUrls sitemapindex & cross-origin rejection
    await assert.rejects(resyncDocSite(adId, archive, db, { profiles: [] }), /启用对应插件并关闭安全模式/)
    const idxProfile = {
      id: 'idx-adapter', marker: 'meta[name="generator"][content="IdxDocs"]', body: 'article', adapter: 'adapters/idx.js',
      adapterCode: `exports.readSite = async ({ source, checkCancel }) => {
        const urls = await host.readSitemapUrls(source, checkCancel);
        const paths = new Set(['index.html', ...(urls || []).map(u => host.pageKey(source.resolve('index.html', u)?.relative || 'index.html'))]);
        return { source, entryPath: 'index.html', paths, readPage: (k, prev) => source.read(k, prev) };
      }`
    }
    const idxId = await importDocSite(httpSiteSource('https://idx.example/docs/'), archive, db, undefined, undefined, undefined, { profiles: [idxProfile] })
    assert.deepEqual(db.listSitePages(idxId).map(p => p.path), ['index.html', 'sub'])
    evilSitemap = true
    await assert.rejects(importDocSite(httpSiteSource('https://idx.example/docs/'), archive, db, undefined, undefined, undefined, { profiles: [idxProfile] }), /超出文档站 sitemap 范围/)
  }, { plugins: [ELECTRON_STUB_PLUGIN], ssr: { noExternal: ['electron'] } })
})

test('DocSite DB: legacy v0 -> v1 migration, session ownership, and searchSiteChunks isolation', async () => {
  const vite = await createVite()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-db-v1-'))
  const dbPath = path.join(root, 'library.db')
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE documents (id TEXT PRIMARY KEY, title TEXT NOT NULL, format TEXT NOT NULL, file_path TEXT, file_hash TEXT, outline_md TEXT, last_scroll_pos REAL DEFAULT 0, last_pdf_page INTEGER NOT NULL DEFAULT 1, reading_percent INTEGER, is_favorite INTEGER NOT NULL DEFAULT 0, last_opened_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE doc_chunks (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, chunk_index INTEGER NOT NULL, page_number INTEGER, heading_path TEXT, content TEXT NOT NULL);
      CREATE VIRTUAL TABLE doc_chunks_fts USING fts5(content, content='doc_chunks', content_rowid='rowid');
      CREATE TRIGGER doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content); END;
      CREATE TRIGGER doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.rowid, old.content); END;
      CREATE TRIGGER doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.rowid, old.content); INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content); END;
      CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, document_version TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, archived_at INTEGER, summary TEXT NOT NULL DEFAULT '', through_id TEXT);
      CREATE TABLE tutor_replays (session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE, payload TEXT NOT NULL);
      CREATE TABLE chat_messages (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, role TEXT NOT NULL, content TEXT NOT NULL, quote_text TEXT, image_path TEXT, sources_json TEXT, created_at INTEGER NOT NULL, session_id TEXT REFERENCES chat_sessions(id) ON DELETE CASCADE, evidence_json TEXT, usage_json TEXT);
      INSERT INTO documents VALUES ('doc-1', '单文档', 'md', 'files/doc-1.md', 'h1', NULL, 0, 1, NULL, 0, NULL, 1, 1);
      INSERT INTO doc_chunks VALUES ('c-doc', 'doc-1', 0, NULL, '快速开始', '单文档中文二元切分检索');
      INSERT INTO chat_sessions VALUES ('s-1', 'doc-1', 'h1', '历史会话', 100, NULL, '历史摘要', 'm-1');
      INSERT INTO chat_messages VALUES ('m-1', 'doc-1', 'user', '测试', NULL, NULL, NULL, 10, 's-1', NULL, NULL);
    `)
    legacy.close()

    db = new LibraryDatabase(dbPath, root)
    const raw = new DatabaseSync(dbPath)
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 1)
    assert.equal(raw.prepare('PRAGMA foreign_key_check').all().length, 0)
    assert.throws(() => raw.prepare('INSERT INTO chat_sessions (id, doc_id, site_id, document_version, updated_at) VALUES (?, NULL, NULL, ?, ?)').run('b1', '', 1))
    assert.throws(() => raw.prepare('INSERT INTO chat_sessions (id, doc_id, site_id, document_version, updated_at) VALUES (?, ?, ?, ?, ?)').run('b2', 'doc-1', 'site-1', '', 1))
    raw.close()

    assert.equal(db.listChatSessions('doc-1')[0].checkpoint.summary, '历史摘要')
    assert.ok(db.searchChunks('doc-1', '二元切分', 5).some(c => c.id === 'c-doc'))

    // Cross-site, removed-page, and pending-page isolation
    const s1 = db.beginSite('https://docs.example/v1/', 'v1', 'docusaurus', [{ path: 'a.html', title: 'V1' }], [], 'v1', (_s, p) => `v1:${p}`)
    const s2 = db.beginSite('https://docs.example/v2/', 'v2', 'docusaurus', [
      { path: 'active.html', title: 'Active' },
      { path: 'retired.html', title: 'Retired' },
      { path: 'pending.html', title: 'Pending' }
    ], [], 'v2', (_s, p) => `v2:${p}`)
    db.publishInitialPage('v2:active.html', 'files/a.html', 'ha', [{ chunkIndex: 0, pageNumber: null, headingPath: 'Sec', content: 'uniqueToken 中文检索隔离' }], 'Active', { pageHash: '1', assets: {} })
    db.publishInitialPage('v2:retired.html', 'files/r.html', 'hr', [{ chunkIndex: 0, pageNumber: null, headingPath: 'Old', content: 'uniqueToken 已移除页面' }], 'Retired', { pageHash: '2', assets: {} })
    db.createNote({ docId: 'v2:retired.html', contentMd: 'keep' })
    db.publishSiteDelta(s2, 0, 'v2', [], ['v2:retired.html'], () => [], () => {}, [], [])

    assert.deepEqual(db.searchSiteChunks(s2, 'uniqueToken 检索隔离 已移除', 10).map(h => h.docId), ['v2:active.html'])
    assert.deepEqual(db.searchSiteChunks(s1, 'uniqueToken', 10), [])
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('DocSite TutorChat: cross-page site session, evidence locator, and capture cleanup on site delete', async () => {
  const linkedom = await import('linkedom')
  const originalDomParser = globalThis.DOMParser
  const originalFetch = globalThis.fetch
  globalThis.DOMParser = linkedom.DOMParser

  await withArchive('mb-tutor-', async ({ vite, archive, db }) => {
    const { TutorChat } = await vite.ssrLoadModule('/src/main/tutorChat.ts')
    const { LlmGateway } = await vite.ssrLoadModule('/src/main/llm.ts')
    const { DEFAULT_PROMPTS } = await vite.ssrLoadModule('/src/shared/defaultPrompts.ts')
    const { locateEvidenceInSections } = await vite.ssrLoadModule('/src/renderer/src/engine/evidenceLocator.ts')

    fs.mkdirSync(path.join(archive, 'captures'), { recursive: true })
    const siteId = db.beginSite('https://tutor.example/', 'Docs', 'sphinx', [
      { path: 'a.html', title: 'Page A' },
      { path: 'b.html', title: 'Page B' }
    ], [
      { key: 1, parent: null, title: 'Guide', path: null, fragment: '' },
      { key: 2, parent: 1, title: null, path: 'a.html', fragment: '' },
      { key: 3, parent: 1, title: null, path: 'b.html', fragment: '' }
    ], null, (_s, p) => `doc-${p}`)
    db.publishInitialPage('doc-a.html', 'files/a.html', 'ha', [{ chunkIndex: 0, pageNumber: null, headingPath: 'Start', content: '安装主程序并配置本地仓库。' }], 'Page A', { pageHash: 'ha', assets: {} })
    db.publishInitialPage('doc-b.html', 'files/b.html', 'hb', [{ chunkIndex: 0, pageNumber: null, headingPath: 'Security', content: '沙箱拦截私网越权访问 secretIsolationToken。' }], 'Page B', { pageHash: 'hb', assets: {} })

    fs.writeFileSync(path.join(archive, 'captures/site-only.png'), 'img')
    const outbound = []
    globalThis.fetch = async (_u, init) => {
      outbound.push(JSON.parse(init.body))
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '依据 [原文 1] 回答。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
    }
    const settings = {
      getRuntimeConfig: () => ({ baseUrl: 'http://localhost:4010/v1', model: 'fixture', apiKey: '', maxTokens: null }),
      getPublicSettings: () => ({ customPrompts: DEFAULT_PROMPTS })
    }
    const tutor = new TutorChat(db, new LlmGateway(settings, archive), settings)
    const session = db.createChatSession(siteId, 'site')
    assert.equal(session.siteId, siteId)

    const evs = []
    await tutor.start({
      requestId: 'r1', sessionId: session.id, question: 'secretIsolationToken 策略是什么？',
      activeDocId: 'doc-a.html', currentChunkIndex: 0, imagePath: 'captures/site-only.png',
      includeFullText: true, enableWebSearch: false
    }, ev => evs.push(ev))
    assert.equal(evs.at(-1).type, 'done')
    assert.ok(outbound[0].messages[0].content.includes('目录路径：Guide > Page A'))
    assert.ok(JSON.stringify(outbound[0].messages).includes('secretIsolationToken'))

    // Evidence locator: heading disambiguation, cross-block match, ambiguous rejection
    const repeated = 'Configuration defaults depend on the active profile.'
    const sections = [
      { index: 0, html: `<h1 data-block-index="0">Guide</h1><h2 data-block-index="1">Auth</h2><p data-block-index="2">${repeated}</p>`, minBlockIndex: 0, maxBlockIndex: 2, headingIds: [], charCount: 80, elementCount: 3, hasHeavyBlock: false },
      { index: 1, html: `<h2 data-block-index="3">Storage</h2><p data-block-index="4">${repeated}</p><p data-block-index="5">Config:</p><p data-block-index="6">Set strict mode.</p>`, minBlockIndex: 3, maxBlockIndex: 6, headingIds: [], charCount: 100, elementCount: 4, hasHeavyBlock: false },
      { index: 2, html: '<h2 data-block-index="7">Dup</h2><p data-block-index="8">Same line.</p><p data-block-index="9">Same line.</p>', minBlockIndex: 7, maxBlockIndex: 9, headingIds: [], charCount: 60, elementCount: 3, hasHeavyBlock: false }
    ]
    assert.deepEqual(locateEvidenceInSections(sections, { index: 1, chunkIndex: 0, pageNumber: null, label: 'Auth', headingPath: 'Guide > Auth', excerpt: repeated }), { secIdx: 0, blockIndex: 2 })
    assert.deepEqual(locateEvidenceInSections(sections, { index: 2, chunkIndex: 0, pageNumber: null, label: 'Storage', headingPath: 'Guide > Storage', excerpt: repeated }), { secIdx: 1, blockIndex: 4 })
    assert.deepEqual(locateEvidenceInSections(sections, { index: 3, chunkIndex: 1, pageNumber: null, label: 'Storage', headingPath: 'Guide > Storage', excerpt: 'Config:\n\nSet strict mode.' }), { secIdx: 1, blockIndex: 5 })
    assert.equal(locateEvidenceInSections(sections, { index: 4, chunkIndex: 2, pageNumber: null, label: 'Dup', headingPath: 'Guide > Dup', excerpt: 'Same line.' }), null)

    // Deleting site removes its session captures
    db.deleteSite(siteId)
    assert.equal(fs.existsSync(path.join(archive, 'captures/site-only.png')), false)
  })

  globalThis.fetch = originalFetch
  if (originalDomParser === undefined) delete globalThis.DOMParser
  else globalThis.DOMParser = originalDomParser
})
