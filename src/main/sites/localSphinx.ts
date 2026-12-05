/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseHTML } from 'linkedom'
import { groupFlowBlocks } from '../../shared/flowChunks'
import type { LibraryDatabase } from '../db'
import type { DocSite } from '../../shared/types'
import profile from './sphinx.json'
import type { PageInputs, PageChange } from './snapshot'
import { startSiteStage, siteAssetRefs } from './siteStage'

function within(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

async function localFile(root: string, relative: string): Promise<string> {
  const candidate = path.resolve(root, relative)
  if (!within(root, candidate)) throw new Error('文档站引用超出所选目录')
  const actual = await fs.realpath(candidate)
  if (!within(root, actual) || !(await fs.stat(actual)).isFile()) throw new Error('无效的站内文件')
  return actual
}

// Sphinx writes JSON inside Search.setIndex(...). Never evaluate the JavaScript wrapper.
function getDocnames(source: string): string[] {
  const match = /^\s*Search\.setIndex\s*\(([\s\S]*)\)\s*;?\s*$/.exec(source)
  const index = match ? JSON.parse(match[1]) : null
  if (!Array.isArray(index?.docnames) || !index.docnames.every((name: unknown) =>
    typeof name === 'string' && !name.includes('\\') && !name.includes(':') && name.split('/').every(part => part && part !== '.' && part !== '..')
  )) throw new Error('不支持此 Sphinx 搜索索引格式')
  return index.docnames
}

function resolveReference(root: string, sitePath: string, raw: string) {
  if (!raw || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(raw.trim())) return null
  const base = pathToFileURL(path.join(root, sitePath))
  // Root-relative site links are relative to the selected build, not the filesystem root.
  const url = new URL(raw.startsWith('/') ? `.${raw}` : raw, raw.startsWith('/') ? pathToFileURL(root + path.sep) : base)
  if (url.protocol !== 'file:' || url.host) return null
  const absolute = fileURLToPath(url)
  if (!within(root, absolute) && absolute !== root) return null
  let relative = path.relative(root, absolute).split(path.sep).join('/')
  if (!relative || url.pathname.endsWith('/')) relative = path.posix.join(relative, 'index.html')
  return { relative, fragment: decodeURIComponent(url.hash.slice(1)) }
}

const allowedTags = new Set('a abbr b blockquote br caption cite code dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre samp section small span strong sub summary sup table tbody td th thead tr ul var wbr'.split(' '))
const assetExt = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i

async function readSite(input: string, checkCancel?: () => void) {
  const root = await fs.realpath(input)
  const index = parseHTML(await fs.readFile(await localFile(root, 'index.html'), 'utf8')).document
  if (!index.querySelector(profile.marker) || !index.querySelector(profile.body)) throw new Error('不支持此目录，请选择 Sphinx 构建后的 HTML 文档站')
  const names = getDocnames(await fs.readFile(await localFile(root, profile.index), 'utf8'))
  const paths = new Set(['index.html'])
  for (const name of names) {
    checkCancel?.()
    let page = `${name}.html`
    try { await localFile(root, page) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      page = `${name}/index.html`
      await localFile(root, page)
    }
    paths.add(page)
  }
  const siteTitle = index.querySelector('title')?.textContent?.trim() || path.basename(root)
  return { root, paths, siteTitle }
}

async function stamp(file: string) {
  const stat = await fs.stat(file, { bigint: true })
  return `${stat.size}:${stat.mtimeNs}`
}

function assetLoader(root: string, archiveRoot: string, assetDir: string, stage?: string) {
  const cache = new Map<string, PageInputs['assets'][string]>()
  return async (relative: string) => {
    const cached = cache.get(relative)
    if (cached) return cached
    const file = await localFile(root, relative)
    const sourceStamp = await stamp(file)
    const bytes = await fs.readFile(file)
    const stored = `${createHash('sha256').update(bytes).digest('hex')}${path.extname(relative).toLowerCase()}`
    const dir = stage ?? path.join(archiveRoot, 'files', assetDir)
    await fs.mkdir(dir, { recursive: true })
    const target = path.join(dir, stored)
    // Content-addressed images are immutable. Don't replace files already used by the reader.
    try { await fs.writeFile(target, bytes, { flag: 'wx' }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const asset = { stamp: sourceStamp, stored }; cache.set(relative, asset)
    return asset
  }
}

async function extractPage(root: string, page: { path: string }, byPath: Map<string, string>, assetDir: string,
  loadAsset: ReturnType<typeof assetLoader>) {
  const file = await localFile(root, page.path)
  const inputs: PageInputs = { stamp: await stamp(file), assets: Object.create(null) }
  const source = await fs.readFile(file, 'utf8')
  const doc = parseHTML(source).document
  const body = doc.querySelector(profile.body)
  if (!body) throw new Error(`未找到文档正文：${page.path}`)
  body.querySelectorAll(profile.remove).forEach(el => el.remove())
  const headings: string[] = []
  const blocks: { headingPath: string; text: string }[] = []
  const title = body.querySelector('h1')?.textContent?.trim() || doc.querySelector('title')?.textContent?.trim() || page.path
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
      const ref = resolveReference(root, page.path, href)
      const target = ref && byPath.get(ref.relative)
      if (ref && target) {
        const anchor = ref.fragment ? `site-anchor-${ref.fragment}` : ''
        el.setAttribute('href', `moonbeam-doc://${target}${anchor ? '#' + encodeURIComponent(anchor) : ''}`)
        el.setAttribute('data-linked-doc-id', target)
        if (anchor) el.setAttribute('data-linked-heading', anchor)
      } else if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) el.setAttribute('href', href)
    }
    if (tag === 'img' && src) {
      const ref = resolveReference(root, page.path, src)
      if (ref && assetExt.test(ref.relative)) {
        const asset = await loadAsset(ref.relative)
        inputs.assets[ref.relative] = asset
        const stored = asset.stored
        el.setAttribute('src', `moonbeam-asset://files/${assetDir}/${stored}`)
      }
    }
  }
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

/** Import or resume the initial local snapshot; never overwrite already published pages. */
export async function importSphinxDirectory(input: string, archiveRoot: string, db: LibraryDatabase, progress?: (site: DocSite) => void) {
  const { root, paths, siteTitle } = await readSite(input)
  const siteId = db.beginLocalSite(root, siteTitle, profile.id,
    [...paths].map(p => ({ path: p, title: p })))
  const pages = db.listSitePages(siteId)
  const byPath = new Map(pages.map(page => [page.path, page.id]))
  const assetDir = `site-${siteId}-assets`
  const loadAsset = assetLoader(root, archiveRoot, assetDir)
  let readyCount = pages.filter(p => p.ready).length
  let lastEvent = 0
  const { revision } = db.siteSnapshot(siteId)
  const report = () => progress?.({ id: siteId, title: siteTitle, pageCount: pages.length, readyCount, revision })
  report()
  for (const page of pages) {
    if (page.ready) continue
    const { html, title, chunks, inputs } = await extractPage(root, page, byPath, assetDir, loadAsset)
    const filePath = `files/${page.id}.html`
    const dest = path.join(archiveRoot, filePath)
    const temp = `${dest}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, html)
      await fs.rename(temp, dest)
      db.publishInitialPage(page.id, filePath, createHash('sha256').update(html).digest('hex'), chunks, title, inputs)
    } finally { await fs.rm(temp, { force: true }) }
    readyCount++
    if (readyCount === pages.length || Date.now() - lastEvent > 250) {
      report()
      lastEvent = Date.now()
    }
  }
  return siteId
}

export async function resyncSphinxDirectory(siteId: string, archiveRoot: string, db: LibraryDatabase,
  options: { signal?: AbortSignal; checkCancel?: () => void; onPrepared?: (page: string) => void } = {}) {
  const checkCancel = () => { options.signal?.throwIfAborted(); options.checkCancel?.() }
  checkCancel()
  const previous = db.siteSnapshot(siteId)
  if (previous.pages.some(p => !p.filePath)) throw new Error('请先继续完成首次导入')
  const { root, paths, siteTitle } = await readSite(previous.root, checkCancel)
  const existing = new Map(previous.pages.map(p => [p.path, p]))
  const byPath = new Map([...paths].map(p => [p, existing.get(p)?.id ?? randomUUID()]))
  const missing = previous.pages.filter(p => !p.removed && !paths.has(p.path))
  const membershipChanged = !!missing.length || [...paths].some(p => !existing.has(p) || existing.get(p)?.removed)
  const assetDir = `site-${siteId}-assets`
  const changes: PageChange[] = [], retired = new Set<string>()
  const stage = await startSiteStage(archiveRoot, siteId, db)
  try {
    const loadAsset = assetLoader(root, archiveRoot, assetDir, stage.dir)
    const resourceStamps = new Map<string, string>()
    let order = -1
    for (const pagePath of paths) {
      ++order; checkCancel()
      const old = existing.get(pagePath)
      const prior: PageInputs | null = old?.inputs ? JSON.parse(old.inputs) : null
      // If membership changed, links on otherwise unchanged pages may now resolve differently.
      if (!membershipChanged && prior && old && prior.stamp === await stamp(await localFile(root, pagePath))) {
        let dirty = false
        for (const [relative, asset] of Object.entries(prior.assets)) {
          let current = resourceStamps.get(relative)
          if (!current) { current = await stamp(await localFile(root, relative)); resourceStamps.set(relative, current) }
          if (current !== asset.stamp) { dirty = true; break }
        }
        if (!dirty) {
          if (old.order !== order) changes.push({ id: old.id, path: pagePath, title: old.title, order, inputs: prior })
          continue
        }
      }
      const { html, chunks, title, inputs } = await extractPage(root, { path: pagePath }, byPath, assetDir, loadAsset)
      const id = byPath.get(pagePath)!
      const hash = createHash('sha256').update(html).digest('hex')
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
      try { await localFile(root, page.path); throw new Error(`页面仍存在但已不在索引中：${page.path}`) }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
      if (page.filePath) retired.add(page.filePath)
      for (const file of await siteAssetRefs(archiveRoot, siteId, page)) retired.add(file)
    }
    checkCancel()
    if (changes.length || missing.length || previous.title !== siteTitle) {
      await stage.promote([...retired], checkCancel)
      checkCancel()
      db.publishSiteDelta(siteId, previous.revision, siteTitle, changes, missing.map(p => p.id),
        id => JSON.parse(readFileSync(path.join(stage.dir, `${id}.chunks.json`), 'utf8')), checkCancel)
    }
    return siteId
  } finally { await stage.finish() }
}
