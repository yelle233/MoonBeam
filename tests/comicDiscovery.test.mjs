import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { parseHTML } from 'linkedom'
import { act, createElement as h } from 'react'
import { createTestServer } from './testHelpers.mjs'

const PLATFORMS = [
  { name: 'desktop', path: '/src/renderer/src/components/ComicOpdsInlinePanel.tsx', exportName: 'ComicOpdsInlinePanel' },
  { name: 'mobile', path: '/src/mobile/components/MobileComicOpdsInlinePanel.tsx', exportName: 'MobileComicOpdsInlinePanel' }
]
const GLOBAL_KEYS = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'Text', 'DocumentFragment', 'IS_REACT_ACT_ENVIRONMENT']
const library = { id: 'library1', name: 'Lib', catalogUrl: 'https://example.org/root', configuredAuthKeys: [], createdAt: 1, updatedAt: 1 }
const feeds = ['A', 'B'].map(id => ({ id, kind: 'navigation', title: `Series ${id}`, href: `https://example.org/${id}` }))

let savedGlobals
let vite
let createRoot
const views = {}

before(async () => {
  const { window, document } = parseHTML('<!doctype html><html><head></head><body></body></html>')
  savedGlobals = Object.fromEntries(GLOBAL_KEYS.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, {
    window,
    document,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Text: window.Text,
    DocumentFragment: window.DocumentFragment,
    IS_REACT_ACT_ENVIRONMENT: true
  })
  ;({ createRoot } = await import('react-dom/client'))
  vite = await createTestServer({ esbuild: { jsx: 'automatic' } })
  for (const platform of PLATFORMS) views[platform.name] = (await vite.ssrLoadModule(platform.path))[platform.exportName]
})

after(async () => {
  await vite?.close()
  for (const key of GLOBAL_KEYS) {
    if (savedGlobals[key]) Object.defineProperty(globalThis, key, savedGlobals[key])
    else delete globalThis[key]
  }
})

function setup(t, platform, downloadResults = []) {
  const imported = []
  const downloads = []
  const notices = []
  const opened = []
  const listeners = new Set()
  let pendingDownload = null
  window.api = {
    browseOpdsCatalog: async (_libraryId, url) => {
      const hit = feeds.find(entry => entry.href === url)
      return {
        url,
        title: hit?.title || 'Catalog',
        canImportFeed: Boolean(hit),
        importableChapterCount: hit ? 1 : 0,
        importablePageCount: hit ? 1 : 0,
        entries: hit ? [] : feeds
      }
    },
    importComicUrl: async (url) => {
      const id = feeds.find(entry => entry.href === url).id
      imported.push(id)
      return { doc: { id, title: `Series ${id}` }, manifest: {} }
    },
    onComicCacheProgress: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
    downloadComicChapters: (docId) => {
      downloads.push(docId)
      if (pendingDownload) return pendingDownload.promise
      const result = downloadResults.length ? downloadResults.shift() : { cached: 1, failed: 0, cancelled: false }
      return Promise.resolve({ docId, manifest: {}, ...result })
    },
    cancelComicDownload: async () => undefined
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  const props = { library, onNotice: message => notices.push(message), onImported: (result, openAfter) => { if (openAfter) opened.push(result.doc.id) } }
  const render = (nextProps = {}) => act(async () => {
    root.render(h(views[platform.name], { ...props, ...nextProps }))
  })
  const button = label => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === label)
  const click = async (label) => {
    const el = button(label)
    if (!el || el.disabled) throw new Error(`${label} unavailable: ${document.body.textContent}`)
    await act(async () => { el.click() })
  }
  const deferDownload = () => {
    pendingDownload = Promise.withResolvers()
    return pendingDownload
  }
  return { render, button, click, imported, downloads, notices, opened, listeners, deferDownload }
}

for (const platform of PLATFORMS) {
  test(`OPDS ${platform.name} adds series A to the shelf and opens series B after navigating between series`, async (t) => {
    const ctx = setup(t, platform)
    await ctx.render()
    await ctx.click('Series A')
    await ctx.click('加入书架')
    await ctx.click('根目录')
    await ctx.click('Series B')
    assert.ok(ctx.button('加入书架'))
    assert.equal(ctx.button('立即阅读'), undefined)
    await ctx.click('加入书架')
    await ctx.click('立即阅读')
    assert.deepEqual(ctx.opened, ['B'])
    assert.deepEqual(ctx.imported, ['A', 'B'])
  })

  for (const [label, result] of [
    ['failed', { cached: 0, failed: 1, cancelled: false }],
    ['partial', { cached: 1, failed: 1, cancelled: false }],
    ['cancelled', { cached: 0, failed: 0, cancelled: true }]
  ]) {
    test(`OPDS ${platform.name} reports an incomplete ${label} download and retries without re-importing`, async (t) => {
      const ctx = setup(t, platform, [result, { cached: 1, failed: 0, cancelled: false }])
      await ctx.render()
      await ctx.click('Series A')
      await ctx.click('加入并离线下载')
      assert.ok(ctx.notices[0].includes(result.cancelled ? '已取消' : '失败 1 页'))
      assert.ok(!document.body.textContent.includes('已完成'))
      assert.ok(ctx.button('立即阅读'))
      assert.equal(ctx.listeners.size, 0)
      await ctx.click('重试下载')
      assert.deepEqual(ctx.imported, ['A'])
      assert.deepEqual(ctx.downloads, ['A', 'A'])
      assert.equal(ctx.notices.at(-1), '已离线下载')
      assert.ok(document.body.textContent.includes('已完成'))
      assert.equal(ctx.listeners.size, 0)
    })
  }

  test(`OPDS ${platform.name} ignores a pending download after the library changes`, async (t) => {
    const ctx = setup(t, platform)
    const pending = ctx.deferDownload()
    await ctx.render()
    await ctx.click('Series A')
    await ctx.click('加入并离线下载')
    assert.equal(ctx.listeners.size, 1)
    await ctx.render({ library: { ...library, id: 'library2' } })
    assert.equal(ctx.listeners.size, 0)
    await act(async () => {
      pending.resolve({ docId: 'A', manifest: {}, cached: 1, failed: 0, cancelled: false })
    })
    assert.equal(ctx.notices.includes('已离线下载'), false)
    assert.equal(ctx.button('立即阅读'), undefined)
    assert.deepEqual(ctx.opened, [])
  })
}
