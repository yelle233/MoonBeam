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
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 2)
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

test('DocSite shared core: pure-JS sha256 matches node:crypto and Web-style SitePlatform/SiteStore runs Sphinx & plugin L2/L3 import/resync', async t => {
  const { createHash, randomUUID } = await import('node:crypto')
  const { parseHTML, DOMParser } = await import('linkedom')
  const vite = await createVite()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-core-'))
  try {
    const { sha256Hex } = await vite.ssrLoadModule('/src/shared/sites/sha256.ts')
    const { decodeUtf8, encodeUtf8, decodeBase64 } = await vite.ssrLoadModule('/src/shared/sites/platform.ts')
    const reference = data => createHash('sha256').update(data).digest('hex')
    const binary = Uint8Array.from({ length: 300 }, (_, i) => (i * 37 + 11) & 0xff)
    for (const sample of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'y'.repeat(1000), '中文文档站：MoonBeam 月光 🌙', binary]) {
      assert.equal(sha256Hex(sample), reference(sample))
    }
    assert.deepEqual([...decodeBase64('aGVsbG8-_w')], [...Buffer.from('aGVsbG8-_w', 'base64')])

    const { importDocSiteCore, resyncDocSiteCore } = await vite.ssrLoadModule('/src/shared/sites/docSiteEngine.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const platform = {
      parseHtml: html => parseHTML(html).document,
      parseXml: xml => new DOMParser().parseFromString(xml, 'text/xml'),
      sha256Hex, randomUuid: () => randomUUID(), decodeUtf8, encodeUtf8, decodeBase64,
    }

    const createMemoryStore = () => {
      const sites = new Map(), files = new Map(), registered = [], deleted = [], stages = new WeakMap()
      let seq = 0
      const siteOf = id => { const s = sites.get(id); if (!s) throw new Error('文档站不存在'); return s }
      const byOrder = (a, b) => a.order - b.order
      const liveFiles = () => {
        const live = new Set()
        for (const s of sites.values()) for (const p of s.pages.values()) {
          if (p.filePath) live.add(p.filePath)
          if (p.inputs) for (const a of Object.values(JSON.parse(p.inputs).assets)) live.add(`files/site-${s.id}-assets/${a.stored}`)
        }
        return live
      }
      const store = {
        registered, deleted, files, sites,
        beginSite(rootUrl, title, profile, pages, entries, scope, pageId, lazyAssets) {
          const id = `site-${++seq}`
          const map = new Map()
          pages.forEach((p, order) => {
            const pid = pageId ? pageId(id, p.path) : randomUUID()
            map.set(pid, { id: pid, path: p.path, title: p.title, filePath: null, hash: null, order, removed: 0, inputs: null, chunks: null })
          })
          sites.set(id, { id, root: rootUrl, title, profile, scope, revision: 0, lazyAssets, entries, nav: [], pages: map })
          return id
        },
        listDocSites: () => [],
        listSitePages(siteId) {
          return [...siteOf(siteId).pages.values()].filter(p => !p.removed).sort(byOrder)
            .map(p => ({ id: p.id, path: p.path, title: p.title, ready: p.filePath !== null }))
        },
        siteSnapshot(siteId) {
          const s = siteOf(siteId)
          return { root: s.root, profile: s.profile, scope: s.scope, title: s.title, revision: s.revision,
            pages: [...s.pages.values()].sort(byOrder).map(({ id, path, title, filePath, hash, order, removed, inputs }) => ({ id, path, title, filePath, hash, order, removed, inputs })) }
        },
        siteNavEntries: siteId => siteOf(siteId).entries,
        isSiteLazyAssets: siteId => siteOf(siteId).lazyAssets,
        hasAssetFile: async (dir, stored) => files.has(`files/${dir}/${stored}`),
        writeDirectAsset: async (dir, stored, bytes) => { if (!files.has(`files/${dir}/${stored}`)) files.set(`files/${dir}/${stored}`, bytes) },
        publishInitialPage: async (siteId, docId, html, hash, chunks, title, inputs, lazyEntries, signal) => {
          signal?.throwIfAborted()
          const page = siteOf(siteId).pages.get(docId)
          files.set(`files/${docId}.html`, html)
          if (lazyEntries.length) registered.push(...lazyEntries)
          Object.assign(page, { filePath: `files/${docId}.html`, hash, title, inputs: JSON.stringify(inputs), chunks })
        },
        discardPendingSitePage: (siteId, docId) => { siteOf(siteId).pages.get(docId).removed = 1 },
        setInitialNavigation(siteId, positions, entries) {
          const s = siteOf(siteId)
          for (const pos of positions) for (const p of s.pages.values()) if (p.path === pos.path) p.order = pos.order
          if (entries) s.entries = entries
        },
        registerSiteAssets: (siteId, assets) => { registered.push(...assets) },
        pruneSiteAssets: () => {},
        deleteSite(siteId) { deleted.push(siteId); sites.delete(siteId) },
        async startStage(siteId) {
          const staged = { assets: new Map(), pages: new Map(), chunks: new Map(), targets: new Map() }
          const handle = {
            writeAsset: async (stored, bytes) => { if (!staged.assets.has(stored)) staged.assets.set(stored, bytes) },
            writePage: async (id, hash, html, chunks) => { const name = `${id}-${hash}.html`; staged.pages.set(name, html); staged.chunks.set(id, chunks); return name },
            addPage: (name, dest) => staged.targets.set(dest, () => staged.pages.get(name)),
            addAsset: (stored, dest) => staged.targets.set(dest, () => staged.assets.get(stored)),
            commit: async (publish, retired, checkCancel) => {
              for (const [dest, read] of staged.targets) if (!files.has(dest)) files.set(dest, read())
              await publish()
              const live = liveFiles()
              for (const file of retired) if (!live.has(file)) files.delete(file)
            },
            abort: async () => {},
          }
          stages.set(handle, staged)
          return handle
        },
        publishSiteDelta(siteId, revision, title, changes, missing, stage, checkCancel, nav, entries) {
          checkCancel()
          const s = siteOf(siteId)
          const staged = stages.get(stage)
          s.title = title
          s.revision = revision + 1
          for (const c of changes) {
            let page = s.pages.get(c.id)
            if (!page) { page = { id: c.id, path: c.path, removed: 0, chunks: null }; s.pages.set(c.id, page) }
            Object.assign(page, { title: c.title, order: c.order, inputs: JSON.stringify(c.inputs) })
            if (c.content) Object.assign(page, { filePath: c.content.filePath, hash: c.content.hash, chunks: staged.chunks.get(c.id) })
          }
          for (const id of missing) { const page = s.pages.get(id); if (page) page.removed = 1 }
          for (const pos of nav) for (const p of s.pages.values()) if (p.path === pos.path) p.order = pos.order
          if (entries) s.entries = entries
          s.nav = nav
        },
        siteAssetRefs: async (siteId, page) => page.inputs
          ? Object.values(JSON.parse(page.inputs).assets).map(a => `files/site-${siteId}-assets/${a.stored}`)
          : [],
      }
      return store
    }

    const sourceDir = path.join(root, 'sphinx')
    fs.cpSync(new URL('./fixtures/sphinx', import.meta.url), sourceDir, { recursive: true })
    const pluginIndex = '<html><head><title>Plugin Docs</title></head><body><p>loading</p></body></html>'
    const pluginIntro = '<html><head><title>intro</title></head><body><p>static shell</p></body></html>'
    const pluginGuide = '<html><head><title>guide</title></head><body><p>guide shell</p></body></html>'
    const renders = []
    const renderPage = async ({ url }) => {
      renders.push(url)
      const name = url.endsWith('/') ? 'index' : url.split('/').pop().replace(/\.html$/, '')
      return {
        finalUrl: url,
        html: `<html><head><meta name="generator" content="L2"><title>Plugin Docs</title></head><body><article><h1>${name} 渲染</h1><p>${name} 正文内容，足够长的段落用于分块测试。</p></article></body></html>`,
      }
    }
    const pluginProfile = {
      id: 'l2l3-plugin', name: 'L2L3', marker: 'meta[name="generator"][content="L2"]', body: 'article',
      browser: { mode: 'render', readySelector: 'article' },
      adapterCode: `exports.readSite = async ({ source, renderPage }) => {
        const paths = new Set(['index.html', 'intro.html', 'guide.html']);
        return {
          source, entryPath: 'index.html', paths,
          pageUrl: (base, href) => new URL(href || base, source.root),
          readPage: async (k, prev) => {
            if (k !== 'guide.html') return source.read(k, prev);
            const r = await renderPage({ url: new URL(k, source.root).href, scopeOrigin: new URL(source.root).origin, readySelector: 'article' });
            return { stamp: JSON.stringify([r.finalUrl, 'l3']), bytes: new TextEncoder().encode(r.html) };
          },
        };
      }`,
    }

    let version = 1
    mockHttpsRoutes(t, (url) => {
      if (url.hostname === 'sphinx-core.example') {
        const rel = url.pathname.slice('/docs/'.length) || 'index.html'
        const file = path.join(sourceDir, rel)
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { status: 404 }
        const mime = rel.endsWith('.svg') ? 'image/svg+xml' : 'text/html'
        return { headers: { 'content-type': mime, etag: `"v${version}-${rel}"` }, body: fs.readFileSync(file) }
      }
      if (url.hostname === 'plugin.example' || url.hostname === 'plugin-cancel.example') {
        const rel = url.pathname.slice('/docs/'.length) || 'index.html'
        const body = { 'index.html': pluginIndex, 'intro.html': pluginIntro, 'guide.html': pluginGuide }[rel]
        return body ? { headers: { 'content-type': 'text/html', etag: `"p-${rel}"` }, body } : { status: 404 }
      }
      return { status: 404 }
    })

    const store = createMemoryStore()
    const sphinxId = await importDocSiteCore(httpSiteSource('https://sphinx-core.example/docs/'), store, platform, { lazyAssets: true })
    const imported = store.sites.get(sphinxId)
    assert.equal(imported.profile, 'sphinx')
    assert.ok(store.registered.some(e => e.kind === 'site' && e.stored.endsWith('.cache')), 'lazy site image registered')
    assert.ok(imported.entries.length > 0, 'navigation tree published')
    const readyPages = store.siteSnapshot(sphinxId).pages
    assert.ok(readyPages.length > 1 && readyPages.every(p => p.filePath), 'every page published')
    for (const p of store.listSitePages(sphinxId)) assert.ok(imported.pages.get(p.id).chunks.length > 0, `chunks for ${p.path}`)
    const indexPage = readyPages.find(p => p.path === 'index.html')
    assert.match(store.files.get(indexPage.filePath), /moonbeam-asset:\/\/files\/site-/)

    const hashesBefore = new Map(readyPages.map(p => [p.path, p.hash]))
    await resyncDocSiteCore(sphinxId, root => httpSiteSource(root), store, platform, { lazyAssets: true })
    assert.equal(store.siteSnapshot(sphinxId).revision, 0, 'unchanged resync publishes nothing')

    version = 2
    const guideFile = path.join(sourceDir, 'guide', 'index.html')
    fs.writeFileSync(guideFile, fs.readFileSync(guideFile, 'utf8').replace('</section></main>', '<p>新增段落用于增量同步验证。</p></section></main>'))
    await resyncDocSiteCore(sphinxId, root => httpSiteSource(root), store, platform, { lazyAssets: true })
    const afterResync = store.siteSnapshot(sphinxId)
    assert.equal(afterResync.revision, 1)
    const changed = afterResync.pages.filter(p => hashesBefore.get(p.path) !== p.hash).map(p => p.path)
    assert.ok(changed.length >= 1 && changed.every(p => p.includes('guide')), `only the edited page changed: ${changed.join(',')}`)

    const pluginId = await importDocSiteCore(httpSiteSource('https://plugin.example/docs/'), store, platform, { profiles: [pluginProfile], renderPage })
    const plugin = store.siteSnapshot(pluginId)
    assert.equal(plugin.profile, 'l2l3-plugin')
    assert.equal(plugin.pages.length, 3)
    assert.ok(renders.some(u => /\/docs\/(index\.html)?$/.test(u)), `L2 entry render: ${renders}`)
    assert.ok(renders.includes('https://plugin.example/docs/intro.html'), `L2 page render: ${renders}`)
    assert.ok(renders.includes('https://plugin.example/docs/guide.html'), `L3 adapter render: ${renders}`)
    assert.match(store.files.get(plugin.pages.find(p => p.path === 'guide.html').filePath), /guide 渲染/)

    const ac = new AbortController()
    await assert.rejects(importDocSiteCore(httpSiteSource('https://plugin-cancel.example/docs/'), store, platform, {
      profiles: [pluginProfile], renderPage, signal: ac.signal, activity: a => { if (a.phase === 'page') ac.abort() },
    }))
    assert.equal(store.deleted.length, 1, 'cancelled import deletes its partial site')
  } finally {
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('DocSite Android entry: cross-origin entry redirect rebinds the root and imports, and HTTPS-to-HTTP downgrade is rejected', async () => {
  const vite = await createVite()
  try {
    const { openAndroidSiteSource } = await vite.ssrLoadModule('/src/mobile/sites/androidSiteSource.ts')
    const pageHtml = '<html><body><h1>Home</h1></body></html>'
    const bodyBase64 = Buffer.from(pageHtml, 'utf8').toString('base64')

    // Models the native fetcher: a redirect is followed and reported through finalUrl.
    const redirectingNative = (method, args) => {
      assert.equal(method, 'site-http:fetch')
      const req = args[0]
      const requested = new URL(req.url)
      // The entry on the old host is redirected to the new host.
      const finalUrl = requested.hostname === 'docs.old.test'
        ? req.url.replace('docs.old.test', 'www.docs.new.test')
        : req.url
      return Promise.resolve({ status: 200, notModified: false, stamp: JSON.stringify([finalUrl, 'hash', 'x']), contentType: 'text/html', bytesBase64: bodyBase64, finalUrl })
    }
    const source = await openAndroidSiteSource('https://docs.old.test/zh/', 'import:cross', redirectingNative)
    const entry = await source.openEntry()
    assert.equal(entry.source.root, 'https://www.docs.new.test/zh/', 'cross-origin entry rebinds the scope root')
    assert.equal(entry.resource.basePath, 'index.html', 'redirected entry resolves to the new root index')

    // HTTPS -> HTTP downgrade: the native side rejects it with ERR_OUT_OF_SCOPE, which must surface to the caller.
    const downgradingNative = (method, args) => {
      const req = args[0]
      if (req.noDowngrade && req.url.startsWith('https://')) {
        // The redirect target is plain HTTP; the native hop check refuses it.
        return Promise.reject(Object.assign(new Error('文档站禁止从 HTTPS 降级重定向到 HTTP'), { code: 'ERR_OUT_OF_SCOPE' }))
      }
      return Promise.resolve({ status: 200, notModified: false, stamp: '', contentType: 'text/html', bytesBase64: bodyBase64, finalUrl: req.url })
    }
    const downgraded = await openAndroidSiteSource('https://docs.secure.test/zh/', 'import:down', downgradingNative)
    await assert.rejects(downgraded.openEntry(), error => error.code === 'ERR_OUT_OF_SCOPE', 'HTTPS entry is never downgraded to HTTP')

    // A payload carrying noDowngrade is sent only for HTTPS entry requests.
    const sent = []
    const recording = (method, args) => {
      sent.push(args[0])
      return Promise.resolve({ status: 200, notModified: false, stamp: '', contentType: 'text/html', bytesBase64: bodyBase64, finalUrl: args[0].url })
    }
    const recorded = await openAndroidSiteSource('https://docs.record.test/zh/', 'import:rec', recording)
    await recorded.openEntry()
    assert.ok(sent.some(req => req.noDowngrade === true), 'HTTPS entry requests ask native to refuse downgrades')
    assert.ok(sent.every(req => req.noDowngrade === false || req.url.startsWith('https://')), 'noDowngrade is only set for HTTPS entries')
  } finally {
    await vite.close()
  }
})

test('MobileApp boots once without useDocSite effect loop, redundant font stylesheet rewrites, or scroll bar churn', async () => {
  const { parseHTML } = await import('linkedom')
  const { window: domWindow, document: domDocument } = parseHTML('<!doctype html><html><head></head><body><div id="root"></div></body></html>')
  const nativeSetTimeout = globalThis.setTimeout.bind(globalThis)
  const nativeClearTimeout = globalThis.clearTimeout.bind(globalThis)
  const activeTimers = new Set()
  const trackedSetTimeout = (cb, ms, ...args) => {
    const id = nativeSetTimeout(() => {
      activeTimers.delete(id)
      cb(...args)
    }, ms)
    activeTimers.add(id)
    return id
  }
  const trackedClearTimeout = (id) => {
    activeTimers.delete(id)
    nativeClearTimeout(id)
  }
  domWindow.setTimeout = trackedSetTimeout
  domWindow.clearTimeout = trackedClearTimeout
  domWindow.requestAnimationFrame = (cb) => trackedSetTimeout(cb, 0)
  domWindow.cancelAnimationFrame = trackedClearTimeout

  const counts = {
    getSettings: 0,
    listDocuments: 0,
    listShelfGroups: 0,
    listFonts: 0,
    notifyRendererReady: 0,
    syncSystemBars: 0
  }
  let fontStyleWrites = 0

  const origCreateElement = domDocument.createElement.bind(domDocument)
  domDocument.createElement = (tag, ...rest) => {
    const el = origCreateElement(tag, ...rest)
    if (String(tag).toLowerCase() === 'style') {
      const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'textContent')
        ?? Object.getOwnPropertyDescriptor(domWindow.Node.prototype, 'textContent')
      Object.defineProperty(el, 'textContent', {
        configurable: true,
        get() { return desc.get.call(this) },
        set(val) {
          if (this.id === 'mb-android-fonts') fontStyleWrites += 1
          return desc.set.call(this, val)
        }
      })
    }
    return el
  }

  const baseSettings = {
    theme: 'light',
    accentColor: '#2f5e4e',
    paperBgPreset: 'ivory',
    fontSize: 16,
    uiFontScale: 100,
    uiFontFamily: 'system',
    readerFontFamily: 'serif',
    modelProviders: [{ id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', fastModel: '', hasApiKey: false, apiKeyPreview: '', builtin: true }],
    activeProviderId: 'openai',
    searchProvider: 'duckduckgo',
    searxngUrl: '',
    temperature: 0.7,
    maxTokens: null,
    customPrompts: {},
    pluginSafeMode: false,
    pluginRegistryUrl: ''
  }
  const sampleDoc = {
    id: 'doc-1',
    title: 'Sample',
    format: 'md',
    filePath: 'files/sample.md',
    fileHash: 'h1',
    outlineMd: null,
    lastScrollPos: 0,
    lastPdfPage: 1,
    readingPercent: 0,
    isFavorite: false,
    coverId: null,
    lastOpenedAt: null,
    createdAt: 1,
    updatedAt: 1
  }

  domWindow.__MOONBEAM_ANDROID__ = {
    syncSystemBars() {
      counts.syncSystemBars += 1
    },
    invoke(callId, method, argsJson) {
      const reply = (val) => trackedSetTimeout(() => {
        domWindow.__onMoonbeamNativeResponse?.(callId, true, JSON.stringify(val))
      }, 2)
      if (method === 'settings:get') { counts.getSettings += 1; return reply({ ...baseSettings }) }
      if (method === 'settings:save') {
        const patch = argsJson ? JSON.parse(argsJson)[0] : {}
        return reply({ ...baseSettings, ...patch })
      }
      if (method === 'doc:list') { counts.listDocuments += 1; return reply([sampleDoc]) }
      if (method === 'shelf-group:list') { counts.listShelfGroups += 1; return reply([]) }
      if (method === 'font:list') {
        counts.listFonts += 1
        return reply({
          fonts: [{ name: 'Noto Serif SC', fileName: 'NotoSerif.ttc', url: 'https://appassets.androidplatform.net/sysfont/NotoSerif.ttc', source: 'system' }],
          defaultSerifUrl: 'https://appassets.androidplatform.net/sysfont/NotoSerif.ttc',
          defaultMonoUrl: 'https://appassets.androidplatform.net/sysfont/Mono.ttf'
        })
      }
      if (method === 'app:renderer-ready') { counts.notifyRendererReady += 1; return reply(null) }
      if (method === 'plugin:list' || method === 'site:list' || method === 'note:list' || method === 'chat:list-sessions' || method === 'chat:list-messages') return reply([])
      if (method === 'app:check-updates') return reply({ status: 'up-to-date', currentVersion: '1.0.8', checkedAt: Date.now(), skippedByCooldown: true })
      return reply(null)
    }
  }

  const captured = {}
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    Element: globalThis.Element,
    Text: globalThis.Text,
    DocumentFragment: globalThis.DocumentFragment,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    __mbMobilePluginRuntime: globalThis.__mbMobilePluginRuntime
  }
  Object.assign(globalThis, {
    window: domWindow,
    document: domDocument,
    Node: domWindow.Node,
    HTMLElement: domWindow.HTMLElement,
    Element: domWindow.Element,
    Text: domWindow.Text,
    DocumentFragment: domWindow.DocumentFragment,
    IS_REACT_ACT_ENVIRONMENT: true,
    __mbMobilePluginRuntime: undefined
  })

  const vite = await createVite({
    esbuild: { jsx: 'automatic' },
    plugins: [{
      name: 'stub-mobile-views',
      enforce: 'pre',
      resolveId(id) {
        if (id === './components/MobileBookshelf') return '\0stub-mb-bookshelf'
        if (id === './components/MobileCalendar') return '\0stub-mb-calendar'
        if (id === './components/MobileReader') return '\0stub-mb-reader'
        if (id === './components/MobileSettings') return '\0stub-mb-settings'
        return null
      },
      load(id) {
        if (id === '\0stub-mb-bookshelf') {
          return `export const MobileBookshelf = (props) => { globalThis.__mbTestProps.bookshelf = props; return null }`
        }
        if (id === '\0stub-mb-calendar') return `export const MobileCalendar = () => null`
        if (id === '\0stub-mb-reader') {
          return `export const MobileReader = (props) => { globalThis.__mbTestProps.reader = props; return null }`
        }
        if (id === '\0stub-mb-settings') {
          return `export const MobileSettings = (props) => { globalThis.__mbTestProps.settings = props; return null }`
        }
        return null
      }
    }]
  })
  globalThis.__mbTestProps = captured

  let root
  try {
    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { installMobileApi } = await vite.ssrLoadModule('/src/mobile/nativeBridge.ts')
    installMobileApi()
    const { MobileApp } = await vite.ssrLoadModule('/src/mobile/MobileApp.tsx')

    root = createRoot(domDocument.getElementById('root'))
    await act(async () => {
      root.render(createElement(MobileApp))
    })
    await act(async () => {
      await new Promise((r) => nativeSetTimeout(r, 150))
    })

    // 1. Boot effect must execute once, not loop on unstable docSite object identity
    assert.equal(counts.getSettings, 1, `getSettings should run once on boot, got ${counts.getSettings}`)
    assert.equal(counts.listDocuments, 1, `listDocuments should run once on boot, got ${counts.listDocuments}`)
    assert.equal(counts.listShelfGroups, 1, `listShelfGroups should run once on boot, got ${counts.listShelfGroups}`)
    assert.equal(counts.listFonts, 1, `font:list should run once on boot, got ${counts.listFonts}`)
    assert.equal(counts.notifyRendererReady, 1, `notifyRendererReady should run once on boot, got ${counts.notifyRendererReady}`)

    // 2. Idle period must produce zero extra font stylesheet rewrites or syncSystemBars calls
    const idleFontWritesBefore = fontStyleWrites
    const idleBarsBefore = counts.syncSystemBars
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120))
    })
    assert.equal(fontStyleWrites, idleFontWritesBefore, 'idle must not rewrite #mb-android-fonts')
    assert.equal(counts.syncSystemBars, idleBarsBefore, 'idle must not invoke syncSystemBars')

    // 3. Changing uiFontFamily does not change @font-face inventory and must not rewrite #mb-android-fonts
    await act(async () => {
      const settingsTab = Array.from(domDocument.querySelectorAll('.m-tab-btn')).find((b) =>
        b.textContent?.includes('设置')
      )
      settingsTab?.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.ok(captured.settings?.onQuickAppearance, 'settings view mounted')
    const writesBeforeFontChoice = fontStyleWrites
    await act(async () => {
      captured.settings.onQuickAppearance({ uiFontFamily: 'sans' })
      await new Promise((r) => setTimeout(r, 30))
    })
    assert.equal(fontStyleWrites, writesBeforeFontChoice, 'changing uiFontFamily must not rewrite #mb-android-fonts')

    // 4. Saving scroll position while reading must not re-run theme/system-bar sync
    await act(async () => {
      domDocument.querySelectorAll('.m-tab-btn')[0]?.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    await act(async () => {
      captured.bookshelf.onOpenDoc(sampleDoc)
      await new Promise((r) => setTimeout(r, 30))
    })
    assert.ok(captured.reader?.onSavePosition, 'reader view mounted')
    const barsBeforeScroll = counts.syncSystemBars
    await act(async () => {
      captured.reader.onSavePosition({ scrollPos: 240, readingPercent: 35 })
      await new Promise((r) => setTimeout(r, 30))
    })
    assert.equal(counts.syncSystemBars, barsBeforeScroll, 'scroll position updates must not re-sync system bars')
  } finally {
    if (root) {
      const { act } = await import('react')
      await act(async () => { root.unmount() })
    }
    for (const id of activeTimers) clearTimeout(id)
    activeTimers.clear()
    delete globalThis.__mbTestProps
    for (const [k, v] of Object.entries(prevGlobals)) {
      if (v === undefined) delete globalThis[k]
      else globalThis[k] = v
    }
    await vite.close()
  }
})
