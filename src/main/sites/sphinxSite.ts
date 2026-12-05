/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { groupFlowBlocks } from '../../shared/flowChunks'
import type { LibraryDatabase } from '../db'
import type { DocSite, SiteImportActivity } from '../../shared/types'
import profile from './sphinx.json'
import type { ProxyResolver } from './siteConnection'
import { localSiteSource, httpSiteSource, type SiteSource } from './siteSource'
import { downloadSlots, inOrder } from './importConcurrency'
import { indexNavigation, pageNavigation } from './siteNavigation'
import type { PageInputs, PageChange } from './snapshot'
import { startSiteStage, siteAssetRefs } from './siteStage'

// Sphinx writes JSON inside Search.setIndex(...). Never evaluate the JavaScript wrapper.
function getDocnames(source: string): string[] {
  const match = /^\s*Search\.setIndex\s*\(([\s\S]*)\)\s*;?\s*$/.exec(source)
  const index = match ? JSON.parse(match[1]) : null
  if (!Array.isArray(index?.docnames) || !index.docnames.every((name: unknown) =>
    typeof name === 'string' && !name.includes('\\') && !name.includes(':') && name.split('/').every(part => part && part !== '.' && part !== '..')
  )) throw new Error('不支持此 Sphinx 搜索索引格式')
  return index.docnames
}

const allowedTags = new Set('a abbr b blockquote br caption cite code dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre samp section small span strong sub summary sup table tbody td th thead tr ul var wbr'.split(' '))
const assetExt = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i

type ReportActivity = (activity: SiteImportActivity) => void

async function readSite(source: SiteSource, checkCancel?: () => void, activity?: ReportActivity, width = 1) {
  activity?.({ phase: 'home' })
  const entry = await source.read('index.html')
  const index = parseHTML(entry.bytes!.toString('utf8')).document
  if (!index.querySelector(profile.marker) || !index.querySelector(profile.body)) throw new Error('不支持此站点，请选择 Sphinx 构建后的文档站首页或目录')
  activity?.({ phase: 'index' })
  const names = getDocnames((await source.read(profile.index)).bytes!.toString('utf8'))
  // An in-scope link to the preferred .html path is already a path hint. The
  // later GET still validates the page; unlinked names keep the mixed-layout probe.
  const linked = new Set<string>()
  const base = entry.basePath ?? 'index.html'
  if (/^https?:\/\//i.test(source.root)) {
    for (const anchor of index.querySelectorAll('a[href]')) {
      const ref = source.resolve(base, anchor.getAttribute('href')!)
      if (ref) linked.add(ref.relative)
    }
  }
  const paths = new Set(['index.html'])
  let checked = 0
  await inOrder(names, width, async name => {
    checkCancel?.()
    let page = `${name}.html`
    if (!paths.has(page) && !linked.has(page)) {
      activity?.({ phase: 'paths', resource: page, checked, total: names.length })
      if (!await source.exists(page)) {
        page = `${name}/index.html`
        activity?.({ phase: 'paths', resource: page, checked, total: names.length })
        if (!await source.exists(page)) throw new Error(`找不到索引中的页面：${name}`)
      }
    }
    return page
  }, page => { paths.add(page); checked++ })
  const siteTitle = index.querySelector('title')?.textContent?.trim() || source.root
  return { paths, siteTitle, entry, tree: indexNavigation(index, source, base, paths) }
}

function assetLoader(source: SiteSource, archiveRoot: string, assetDir: string, stage?: string, onRead?: (relative: string) => void) {
  type Asset = PageInputs['assets'][string]
  const cache = new Map<string, Promise<Asset | Error>>()
  const writes = new Map<string, Promise<void>>() // Different URLs can return identical bytes.
  async function fetchAsset(key: string, prior?: Asset) {
    const external = key.startsWith('https://')
    const relative = external ? key : key.slice(2) // Internal asset keys are prefixed with ./
    onRead?.(relative)
    let resource: Awaited<ReturnType<SiteSource['read']>>
    if (external) {
      try { resource = await source.externalImages.read(relative, prior?.stamp) }
      catch (cause) {
        const error = new Error(`无法归档外部图片 ${relative}：${cause instanceof Error ? cause.message : cause}`, { cause })
        return error
      }
    } else resource = await source.read(relative, prior?.stamp)
    const { bytes, stamp: sourceStamp } = resource
    if (!bytes && prior) return prior
    if (!bytes) throw new Error(`缺少资源内容：${relative}`)
    const stored = `${createHash('sha256').update(bytes).digest('hex')}${resource.imageExt ?? path.extname(relative).toLowerCase()}`
    let write = writes.get(stored)
    if (!write) {
      const dir = stage ?? path.join(archiveRoot, 'files', assetDir)
      write = fs.mkdir(dir, { recursive: true }).then(() => fs.writeFile(path.join(dir, stored), bytes, { flag: 'wx' }))
        .catch(error => { if (error.code !== 'EEXIST') throw error })
      writes.set(stored, write)
    }
    await write
    return { stamp: sourceStamp, stored }
  }
  return async (key: string, prior?: Asset) => {
    let pending = cache.get(key)
    if (!pending) { pending = fetchAsset(key, prior); cache.set(key, pending) }
    const asset = await pending
    if (asset instanceof Error) {
      if (prior) throw asset // A resync must not discard a previously published image.
      return null
    }
    return asset
  }
}

async function extractPage(source: SiteSource, page: { path: string }, byPath: Map<string, string>, assetDir: string,
  loadAsset: ReturnType<typeof assetLoader>, resource: Awaited<ReturnType<SiteSource['read']>>, prior?: PageInputs | null, width = 1) {
  const doc = parseHTML(resource.bytes!.toString('utf8')).document
  const base = resource.basePath ?? page.path
  const next = doc.querySelector(profile.next)?.getAttribute('href')
  const inputs: PageInputs = { stamp: resource.stamp, next: next ? source.resolve(base, next)?.relative ?? null : null, assets: Object.create(null), imagesComplete: true }
  const body = doc.querySelector(profile.body)
  if (!body) throw new Error(`未找到文档正文：${page.path}`)
  body.querySelectorAll(profile.remove).forEach(el => el.remove())
  const headings: string[] = []
  const blocks: { headingPath: string; text: string }[] = []
  const title = body.querySelector('h1')?.textContent?.trim() || doc.querySelector('title')?.textContent?.trim() || page.path
  const images: { el: Element; key: string | null }[] = []
  // Copy only content markup. Source CSS, event handlers, internal data attributes and remote loads are not trusted.
  for (const el of Array.from(body.querySelectorAll('*'))) {
    const tag = el.localName.toLowerCase()
    if (!allowedTags.has(tag)) { el.replaceWith(...Array.from(el.childNodes)); continue }
    const id = el.getAttribute('id')
    const href = el.getAttribute('href')
    const src = el.getAttribute('src')
    for (const attr of Array.from(el.attributes)) {
      if (!['alt', 'title', 'colspan', 'rowspan'].includes(attr.name)) el.removeAttribute(attr.name)
    }
    if (id) el.id = `site-anchor-${id}`
    if (tag === 'a' && href) {
      const ref = source.resolve(base, href)
      const target = ref && byPath.get(ref.relative)
      if (ref && target) {
        const anchor = ref.fragment ? `site-anchor-${ref.fragment}` : ''
        el.setAttribute('href', `moonbeam-doc://${target}${anchor ? '#' + encodeURIComponent(anchor) : ''}`)
        el.setAttribute('data-linked-doc-id', target)
        if (anchor) el.setAttribute('data-linked-heading', anchor)
      } else if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) el.setAttribute('href', href)
    }
    if (tag === 'img') {
      const ref = src && source.resolve(base, src)
      // Prefix local keys so a path from the document can never select the external transport.
      const key = ref && assetExt.test(ref.relative) ? `./${ref.relative}` : src && !ref ? source.externalImages.resolve(src) : null
      images.push({ el, key })
    }
  }
  // Fetch concurrently; apply in DOM order so dependency manifests and block text stay deterministic.
  await inOrder(images, width, async ({ key }) => key ? loadAsset(key, prior?.assets[key]) : null, (asset, { el, key }) => {
    if (asset && key) {
      inputs.assets[key] = asset
      el.setAttribute('src', `moonbeam-asset://files/${assetDir}/${asset.stored}`)
    } else {
      if (key) inputs.imagesComplete = false
      el.replaceWith(doc.createTextNode(el.getAttribute('alt') ?? ''))
    }
  })
  for (const el of body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,pre,li,dt,dd,blockquote,table')) {
    // Nested list items/paragraphs belong to the enclosing text block, not both.
    if (el.parentElement?.closest('[data-block-index]')) continue
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (/^h[1-6]$/.test(el.localName)) {
      const level = Number(el.localName[1])
      headings.length = level - 1
      headings.push(text)
      if (!el.id) el.id = `site-heading-${blocks.length}`
    }
    el.setAttribute('data-block-index', String(blocks.length))
    blocks.push({ text, headingPath: headings.filter(Boolean).join(' > ') })
  }
  return { html: body.innerHTML, chunks: groupFlowBlocks(blocks).chunks, title, inputs }
}

/** Import or resume the initial snapshot; never overwrite already published pages. */
export async function importSphinxSite(source: SiteSource, archiveRoot: string, db: LibraryDatabase, progress?: (site: DocSite) => void, activity?: ReportActivity, signal?: AbortSignal) {
  const width = /^https?:\/\//i.test(source.root) ? downloadSlots : 1
  let incompleteSiteId: string | undefined
  try {
    signal?.throwIfAborted()
    const { paths, siteTitle, tree, entry } = await readSite(source, () => signal?.throwIfAborted(), activity, width)
    signal?.throwIfAborted()
    const siteId = db.beginSite(source.root, siteTitle, profile.id, [...paths].map(p => ({ path: p, title: p })), tree)
    const pages = db.listSitePages(siteId)
    const byPath = new Map(pages.map(page => [page.path, page.id]))
    const assetDir = `site-${siteId}-assets`
    let readyCount = pages.filter(p => p.ready).length
    const loadAsset = assetLoader(source, archiveRoot, assetDir, undefined, resource =>
      activity?.({ phase: 'asset', resource, ready: readyCount, total: pages.length }))
    const unread = pages.filter(page => !page.ready)
    if (unread.length) incompleteSiteId = siteId
    const reportPage = (i: number) => {
      if (i < unread.length) activity?.({ phase: 'page', resource: unread[i].path, ready: readyCount, total: pages.length })
    }
    let lastEvent = 0
    const report = () => { if (progress) progress(db.listDocSites(siteId)[0]) }
    report()
    reportPage(0)
    await inOrder(unread, width, async page => {
      signal?.throwIfAborted()
      const resource = page.path === 'index.html' ? entry : await source.read(page.path)
      return extractPage(source, page, byPath, assetDir, loadAsset, resource, undefined, width)
    }, async ({ html, title, chunks, inputs }, page, i) => {
      signal?.throwIfAborted()
      const filePath = `files/${page.id}.html`
      const dest = path.join(archiveRoot, filePath)
      const temp = `${dest}.${randomUUID()}.tmp`
      try {
        await fs.writeFile(temp, html)
        signal?.throwIfAborted()
        await fs.rename(temp, dest)
        db.publishInitialPage(page.id, filePath, createHash('sha256').update(html).digest('hex'), chunks, title, inputs)
      } finally { await fs.rm(temp, { force: true }) }
      readyCount++
      reportPage(i + 1)
      if (readyCount < pages.length && Date.now() - lastEvent > 250) {
        report()
        lastEvent = Date.now()
      }
    })
    if (unread.length) {
      activity?.({ phase: 'navigation', ready: readyCount, total: pages.length })
      signal?.throwIfAborted()
      const next = new Map(db.siteSnapshot(siteId).pages.map(p => [p.path, p.inputs && JSON.parse(p.inputs).next]))
      db.setInitialNavigation(siteId, pageNavigation(new Set(byPath.keys()), db.siteNavEntries(siteId), next))
      report()
    }
    return siteId
  } catch (error) {
    if (!signal?.aborted) throw error // Network failures can still be retried.
    // inOrder has drained all page/image writes. Never delete a completed duplicate.
    if (incompleteSiteId) db.deleteSite(incompleteSiteId)
    throw signal.reason
  }
}

export async function resyncSphinxSite(siteId: string, archiveRoot: string, db: LibraryDatabase,
  options: { resolveProxy?: ProxyResolver; signal?: AbortSignal; checkCancel?: () => void; onPrepared?: (page: string) => void } = {}) {
  const checkCancel = () => { options.signal?.throwIfAborted(); options.checkCancel?.() }
  checkCancel()
  const previous = db.siteSnapshot(siteId)
  if (previous.pages.some(p => !p.filePath)) throw new Error('请先继续完成首次导入')
  const source = /^https?:\/\//i.test(previous.root) ? httpSiteSource(previous.root, options.resolveProxy) : await localSiteSource(previous.root, options.resolveProxy)
  const { paths, siteTitle, tree, entry } = await readSite(source, checkCancel)
  const existing = new Map(previous.pages.map(p => [p.path, p]))
  const byPath = new Map([...paths].map(p => [p, existing.get(p)?.id ?? randomUUID()]))
  const missing = previous.pages.filter(p => !p.removed && !paths.has(p.path))
  const membershipChanged = !!missing.length || [...paths].some(p => !existing.has(p) || existing.get(p)?.removed)
  const assetDir = `site-${siteId}-assets`
  const changes: PageChange[] = [], retired = new Set<string>()
  const stage = await startSiteStage(archiveRoot, siteId, db)
  try {
    const loadAsset = assetLoader(source, archiveRoot, assetDir, stage.dir)
    const next = new Map<string, string | null>()
    let order = -1
    for (const pagePath of paths) {
      ++order; checkCancel()
      const old = existing.get(pagePath)
      const prior: PageInputs | null = old?.inputs ? JSON.parse(old.inputs) : null
      // If membership changed, links on otherwise unchanged pages may now resolve differently.
      const compare = !membershipChanged && prior?.imagesComplete === true
      let resource = pagePath === 'index.html' ? entry : await source.read(pagePath, compare ? prior.stamp : undefined)
      if (compare && old && prior.stamp === resource.stamp) {
        let dirty = false
        for (const [relative, asset] of Object.entries(prior.assets)) {
          if ((await loadAsset(relative, asset))?.stamp !== asset.stamp) dirty = true
        }
        if (!dirty) { next.set(pagePath, prior.next ?? null); continue }
      }
      if (!resource.bytes) resource = await source.read(pagePath)
      const { html, chunks, title, inputs } = await extractPage(source, { path: pagePath }, byPath, assetDir, loadAsset, resource, prior)
      next.set(pagePath, inputs.next ?? null)
      const id = byPath.get(pagePath)!
      const hash = createHash('sha256').update(html).digest('hex')
      if (old && !old.removed && old.hash === hash && old.title === title && old.inputs === JSON.stringify(inputs)) continue
      const change: PageChange = { id, path: pagePath, order, title, inputs }
      if (hash !== old?.hash) {
        const name = `${id}-${hash}.html`, filePath = `files/${name}`
        await fs.writeFile(path.join(stage.dir, name), html)
        stage.add(path.join(stage.dir, name), filePath)
        await fs.writeFile(path.join(stage.dir, `${id}.chunks.json`), JSON.stringify(chunks))
        change.content = { filePath, hash }
        if (old?.filePath) retired.add(old.filePath)
      }
      for (const asset of Object.values(inputs.assets)) stage.add(path.join(stage.dir, asset.stored), `files/${assetDir}/${asset.stored}`)
      if (old?.filePath) {
        for (const file of await siteAssetRefs(archiveRoot, siteId, old)) retired.add(file)
      }
      changes.push(change)
      options.onPrepared?.(pagePath)
    }
    // Absence from searchindex alone is not a deletion. If the file is still present,
    // preserve the old snapshot rather than silently deleting a page on incomplete evidence.
    for (const page of missing) {
      if (await source.exists(page.path)) throw new Error(`页面仍存在但已不在索引中：${page.path}`)
      if (page.filePath) retired.add(page.filePath)
      for (const file of await siteAssetRefs(archiveRoot, siteId, page)) retired.add(file)
    }
    checkCancel()
    const changedPaths = new Set(changes.map(p => p.path))
    const nav = pageNavigation(paths, tree, next).filter(n => {
      const old = existing.get(n.path)
      return changedPaths.has(n.path) || old?.order !== n.order
    })
    const treeChanged = JSON.stringify(tree) !== JSON.stringify(db.siteNavEntries(siteId))
    if (changes.length || missing.length || nav.length || treeChanged || previous.title !== siteTitle) {
      await stage.promote([...retired], checkCancel)
      checkCancel()
      db.publishSiteDelta(siteId, previous.revision, siteTitle, changes, missing.map(p => p.id),
        id => JSON.parse(readFileSync(path.join(stage.dir, `${id}.chunks.json`), 'utf8')), checkCancel, nav, treeChanged ? tree : undefined)
    }
    return siteId
  } finally { await stage.finish() }
}
