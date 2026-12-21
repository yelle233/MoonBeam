import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { parseHTML } from 'linkedom'
import { act, createElement as h } from 'react'
import { createTestServer } from './testHelpers.mjs'

const PLATFORMS = [
  {
    name: 'desktop',
    opdsPath: '/src/renderer/src/components/ComicOpdsInlinePanel.tsx',
    opdsExport: 'ComicOpdsInlinePanel',
    discoverPath: '/src/renderer/src/components/ComicDiscoverView.tsx',
    discoverExport: 'ComicDiscoverView',
    card: '.comic-discover-card',
    pill: '.comic-discover-count-pill',
    previewCover: '.comic-discover-preview-cover img',
    searchInput: '.comic-discover-search input',
    manage: '.comic-discover-manage-btn'
  },
  {
    name: 'mobile',
    opdsPath: '/src/mobile/components/MobileComicOpdsInlinePanel.tsx',
    opdsExport: 'MobileComicOpdsInlinePanel',
    discoverPath: '/src/mobile/components/MobileComicDiscoverView.tsx',
    discoverExport: 'MobileComicDiscoverView',
    card: '.m-discover-card',
    pill: '.m-discover-count-pill',
    previewCover: '.m-opds-import-cover img',
    searchInput: '.m-search-box input',
    manage: '.m-discover-manage-btn'
  }
]
const GLOBAL_KEYS = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'Text', 'DocumentFragment', 'IS_REACT_ACT_ENVIRONMENT']
const library = { id: 'library1', name: 'Lib', catalogUrl: 'https://example.org/root', configuredAuthKeys: [], createdAt: 1, updatedAt: 1 }
const feeds = ['A', 'B'].map(id => ({ id, kind: 'navigation', title: 'Series ' + id, href: 'https://example.org/' + id }))
const customSource = { id: 'custom:test', name: 'Demo', builtin: false, authFields: [], urlPatterns: [], customKind: 'json', supportsSearch: true, browseTabs: [{ id: 'hot', label: '热门' }, { id: 'new', label: '最新' }] }
const pluginSource = { id: 'plugin:example', name: 'Demo plugin', pluginId: 'demo', builtin: false, authFields: [], urlPatterns: [], supportsSearch: true, browseTabs: [{ id: 'hot', label: '热门' }] }
const suwayomiServer = { id: 's1', name: 'Srv', serverUrl: 'http://127.0.0.1:4567', authMode: 'none', configuredAuthKeys: [], createdAt: 1, updatedAt: 1 }
const LIST_COVER = 'data:image/png;base64,LIST'
const DETAIL_COVER = 'data:image/png;base64,DETAIL'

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
  if (!('oninput' in document)) Object.defineProperty(document, 'oninput', { configurable: true, writable: true, value: null })
  ;({ createRoot } = await import('react-dom/client'))
  vite = await createTestServer({ esbuild: { jsx: 'automatic' } })
  for (const platform of PLATFORMS) {
    views[platform.name] = {
      opds: (await vite.ssrLoadModule(platform.opdsPath))[platform.opdsExport],
      discover: (await vite.ssrLoadModule(platform.discoverPath))[platform.discoverExport]
    }
  }
})

after(async () => {
  await vite?.close()
  for (const key of GLOBAL_KEYS) {
    if (savedGlobals[key]) Object.defineProperty(globalThis, key, savedGlobals[key])
    else delete globalThis[key]
  }
})

function mount(t, View, props) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  let current = props
  const render = (patch = {}) => {
    current = { ...current, ...patch }
    return act(async () => {
      root.render(h(View, current))
    })
  }
  const button = label => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === label)
  const click = async label => {
    const el = button(label)
    if (!el || el.disabled) throw new Error(`${label} unavailable: ${document.body.textContent}`)
    await act(async () => { el.click() })
  }
  const clickSelector = async (selector, index = 0) => {
    const el = document.querySelectorAll(selector)[index]
    if (!el) throw new Error(`${selector} missing: ${document.body.textContent}`)
    await act(async () => { el.click() })
  }
  return { render, button, click, clickSelector }
}

function installApi(overrides = {}) {
  const state = {
    custom: [customSource],
    plugins: [],
    suwayomiServers: [],
    suwayomiSources: [],
    opdsLibraries: [],
    items: [{ sourceId: 'custom:test', sourceName: 'Demo', title: 'One', url: 'https://example.org/one' }],
    detailCover: undefined,
    detailNull: false,
    previews: {},
    downloadResults: [],
    ...overrides
  }
  const rec = { sourceLists: 0, calls: [], covers: [], imports: [], importOptions: [], previews: [], downloads: [], notices: [], opds: [], suwaThumbs: [], suwaCalls: [], opened: [] }
  const listeners = new Set()
  window.api = {
    listComicSources: async () => {
      rec.sourceLists++
      return [...state.custom, ...state.plugins]
    },
    listCustomComicSources: async () => state.custom.map(c => ({ ...c, kind: 'json', enabled: true, createdAt: 1, updatedAt: 1 })),
    listSuwayomiServers: async () => state.suwayomiServers,
    listSuwayomiServerSources: async () => state.suwayomiSources,
    browseSuwayomiServer: async (serverId, sourceId, tabId, page) => {
      rec.suwaCalls.push([serverId, sourceId, tabId, page])
      return { items: [{ sourceId, sourceName: 'Sub', title: 'Sub title', url: 'https://suwa.example/series/1', coverUrl: 'https://suwa.example/cover.png' }], page, hasNextPage: false }
    },
    fetchSuwayomiThumbnail: async (serverId, url) => {
      rec.suwaThumbs.push([serverId, url])
      return 'data:image/png;base64,SUWA'
    },
    listOpdsLibraries: async () => state.opdsLibraries,
    browseOpdsCatalog: async (libraryId, url) => {
      rec.opds.push([libraryId, url])
      const hit = feeds.find(entry => entry.href === url)
      return {
        url,
        title: hit ? hit.title : 'Catalog',
        canImportFeed: Boolean(hit),
        importableChapterCount: hit ? 1 : 0,
        importablePageCount: hit ? 1 : 0,
        entries: hit ? [] : feeds
      }
    },
    browseComicSource: async (sourceId, tabId, page) => {
      rec.calls.push([sourceId, tabId, page])
      return { items: state.items.map(item => ({ ...item, sourceId })), page, hasNextPage: true }
    },
    fetchComicSourceThumbnail: async (sourceId, url) => {
      rec.covers.push(url)
      if (url === 'https://example.org/detail.png') return state.detailNull ? null : DETAIL_COVER
      if (url === 'https://example.org/list.png') return LIST_COVER
      return 'data:image/png;base64,COVER'
    },
    previewComicSeries: async (url, sourceId, options) => {
      rec.previews.push([url, sourceId, options])
      const entry = state.previews[url]
      if (entry) return entry
      return { title: 'One', coverUrl: state.detailCover, chapterCount: 1, chapters: [{ id: 'c1', title: 'C1' }] }
    },
    importComicUrl: async (url, sourceId, options) => {
      rec.imports.push([url, sourceId])
      rec.importOptions.push(options)
      return { doc: { id: url.split('/').pop(), title: 'One' }, manifest: {} }
    },
    onComicCacheProgress: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
    downloadComicChapters: async (docId) => {
      rec.downloads.push(docId)
      const result = state.downloadResults.length ? state.downloadResults.shift() : { cached: 1, failed: 0, cancelled: false }
      return { docId, manifest: {}, ...result }
    },
    cancelComicDownload: async () => undefined
  }
  return { state, rec, listeners }
}

for (const platform of PLATFORMS) {
  const setupOpds = (t, downloadResults = []) => {
    const api = installApi({ downloadResults })
    const ctx = mount(t, views[platform.name].opds, {
      library,
      onNotice: message => api.rec.notices.push(message),
      onImported: (result, open) => { if (open) api.rec.opened.push(result.doc.id) }
    })
    return { ...ctx, ...api, importedIds: () => api.rec.imports.map(([url]) => url.split('/').pop()) }
  }
  const typeSearch = (text) => act(async () => {
    const input = document.querySelector(platform.searchInput)
    if (!input.type) input.type = 'text'
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, text)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const setupDiscover = (t, options = {}) => {
    const api = installApi(options)
    const ctx = mount(t, views[platform.name].discover, {
      active: true,
      pluginRevision: 0,
      onImported: () => undefined,
      onOpenDoc: () => undefined,
      onNotice: message => api.rec.notices.push(message)
    })
    return { ...ctx, ...api }
  }

  test(`OPDS ${platform.name} adds series A to the shelf and opens series B after navigating between series`, async (t) => {
    const ctx = setupOpds(t)
    await ctx.render()
    await ctx.click('Series A')
    await ctx.click('加入书架')
    await ctx.click('根目录')
    await ctx.click('Series B')
    assert.ok(ctx.button('加入书架'))
    assert.equal(ctx.button('立即阅读'), undefined)
    await ctx.click('加入书架')
    await ctx.click('立即阅读')
    assert.deepEqual(ctx.rec.opened, ['B'])
    assert.deepEqual(ctx.importedIds(), ['A', 'B'])
  })

  for (const [label, result] of [
    ['failed', { cached: 0, failed: 1, cancelled: false }],
    ['partial', { cached: 1, failed: 1, cancelled: false }],
    ['cancelled', { cached: 0, failed: 0, cancelled: true }]
  ]) {
    test(`OPDS ${platform.name} reports an incomplete ${label} download and retries without re-importing`, async (t) => {
      const ctx = setupOpds(t, [result, { cached: 1, failed: 0, cancelled: false }])
      await ctx.render()
      await ctx.click('Series A')
      await ctx.click('加入并离线下载')
      assert.ok(ctx.rec.notices[0].includes(result.cancelled ? '已取消' : '失败 1 页'))
      assert.ok(!document.body.textContent.includes('已完成'))
      assert.ok(ctx.button('立即阅读'))
      assert.equal(ctx.listeners.size, 0)
      await ctx.click('重试下载')
      assert.deepEqual(ctx.importedIds(), ['A'])
      assert.deepEqual(ctx.rec.downloads, ['A', 'A'])
      assert.equal(ctx.rec.notices.at(-1), '已离线下载')
      assert.ok(document.body.textContent.includes('已完成'))
      assert.equal(ctx.listeners.size, 0)
    })
  }

  test(`OPDS ${platform.name} ignores a pending download after the library changes`, async (t) => {
    const pending = Promise.withResolvers()
    const ctx = setupOpds(t)
    window.api.downloadComicChapters = (docId) => { ctx.rec.downloads.push(docId); return pending.promise }
    await ctx.render()
    await ctx.click('Series A')
    await ctx.click('加入并离线下载')
    assert.equal(ctx.listeners.size, 1)
    await ctx.render({ library: { ...library, id: 'library2' } })
    assert.equal(ctx.listeners.size, 0)
    await act(async () => {
      pending.resolve({ docId: 'A', manifest: {}, cached: 1, failed: 0, cancelled: false })
    })
    assert.equal(ctx.rec.notices.includes('已离线下载'), false)
    assert.equal(ctx.button('立即阅读'), undefined)
    assert.deepEqual(ctx.rec.opened, [])
  })

  test(`discovery #90 ${platform.name}: manual refresh, tab switch and next page each request the current source`, async (t) => {
    const ctx = setupDiscover(t)
    await ctx.render()
    assert.deepEqual(ctx.rec.calls, [['custom:test', 'hot', 1]])
    await act(async () => document.querySelector('button[aria-label="刷新"]').click())
    await ctx.click('最新')
    await ctx.click('下一页')
    assert.deepEqual(ctx.rec.calls.slice(1), [['custom:test', 'hot', 1], ['custom:test', 'new', 1], ['custom:test', 'new', 2]])
  })

  test(`discovery #89 ${platform.name}: hiding and showing keeps the selected tab and page without new requests`, async (t) => {
    const ctx = setupDiscover(t)
    await ctx.render()
    await ctx.click('最新')
    await ctx.click('下一页')
    const before = ctx.rec.calls.length
    const sourcesBefore = ctx.rec.sourceLists
    await ctx.render({ active: false })
    await ctx.render({ active: true })
    assert.equal(ctx.rec.calls.length, before)
    assert.equal(ctx.rec.sourceLists, sourcesBefore)
    assert.equal(ctx.rec.calls.at(-1)[1], 'new')
    assert.equal(ctx.rec.calls.at(-1)[2], 2)
  })

  test(`discovery #89 ${platform.name}: plugin revisions reload sources only while active`, async (t) => {
    const ctx = setupDiscover(t)
    await ctx.render({ active: true, pluginRevision: 0 })
    assert.equal(ctx.rec.sourceLists, 1)
    assert.deepEqual(ctx.rec.calls, [['custom:test', 'hot', 1]])
    await ctx.render({ active: true, pluginRevision: 0 })
    assert.equal(ctx.rec.sourceLists, 1)
    assert.equal(ctx.rec.calls.length, 1)

    ctx.state.plugins.push(pluginSource)
    await ctx.render({ active: false, pluginRevision: 1 })
    assert.equal(ctx.rec.sourceLists, 1)
    await ctx.render({ active: true, pluginRevision: 1 })
    assert.equal(ctx.rec.sourceLists, 2)
    assert.equal(document.querySelector(platform.pill).textContent, '2')

    ctx.state.plugins.length = 0
    await ctx.render({ active: true, pluginRevision: 2 })
    assert.equal(document.querySelector(platform.pill).textContent, '1')
    assert.equal(ctx.rec.sourceLists, 3)
  })

  test(`discovery #89 ${platform.name}: a plugin added while hidden appears after reactivation`, async (t) => {
    const ctx = setupDiscover(t, { custom: [] })
    await ctx.render({ active: true, pluginRevision: 0 })
    assert.equal(document.querySelector(platform.pill).textContent, '0')
    assert.ok(document.body.textContent.includes('未配置漫画源'))
    ctx.state.plugins.push(pluginSource)
    await ctx.render({ active: false, pluginRevision: 1 })
    await ctx.render({ active: true, pluginRevision: 1 })
    assert.ok(document.querySelector(platform.pill)?.textContent === '1', 'plugin count not reached')
    assert.ok(ctx.rec.calls.some(([id]) => id === 'plugin:example'), 'plugin source was not browsed')
    assert.ok(document.body.textContent.includes('One'), 'plugin card not shown')
  })

  test(`discovery #91 ${platform.name}: preview uses the detail cover and keeps it while hidden`, async (t) => {
    const ctx = setupDiscover(t, {
      items: [{ sourceId: 'custom:test', sourceName: 'Demo', title: 'One', url: 'https://example.org/one', coverUrl: 'https://example.org/list.png' }],
      detailCover: 'https://example.org/detail.png'
    })
    await ctx.render({ active: true })
    await ctx.clickSelector(platform.card)
    assert.ok(document.querySelector(platform.previewCover)?.getAttribute('src') === DETAIL_COVER, 'detail cover not shown')
    await ctx.render({ active: false })
    assert.equal(document.querySelector('[role="dialog"]'), null)
    await ctx.render({ active: true })
    assert.equal(document.querySelector(platform.previewCover)?.getAttribute('src'), DETAIL_COVER)
    assert.ok(ctx.rec.covers.includes('https://example.org/detail.png'))
  })

  test(`discovery #91 ${platform.name}: preview falls back to the list cover when the detail image is missing`, async (t) => {
    const ctx = setupDiscover(t, {
      items: [{ sourceId: 'custom:test', sourceName: 'Demo', title: 'One', url: 'https://example.org/one', coverUrl: 'https://example.org/list.png' }],
      detailCover: 'https://example.org/detail.png',
      detailNull: true
    })
    await ctx.render({ active: true })
    assert.ok(document.querySelector(platform.card + ' img')?.getAttribute('src') === LIST_COVER, 'list cover not loaded')
    await ctx.clickSelector(platform.card)
    assert.ok(ctx.rec.covers.includes('https://example.org/detail.png') && document.querySelector(platform.previewCover)?.getAttribute('src') === LIST_COVER, 'list cover not shown in preview')
  })

  test(`discovery #88 ${platform.name}: failed offline download shows the error and retries without re-importing`, async (t) => {
    const ctx = setupDiscover(t, {
      detailCover: 'https://example.org/detail.png',
      downloadResults: [{ cached: 0, failed: 1, cancelled: false }, { cached: 1, failed: 0, cancelled: false }]
    })
    await ctx.render({ active: true })
    await ctx.clickSelector(platform.card)
    assert.ok(ctx.button('离线下载') && !ctx.button('离线下载').disabled, 'offline download not enabled')
    assert.equal(document.querySelector(platform.previewCover)?.getAttribute('src'), DETAIL_COVER)
    await ctx.click('离线下载')
    assert.ok(document.querySelector('[role="alert"]')?.textContent.includes('失败 1 页'), 'failure not shown')
    assert.ok(ctx.rec.notices.includes('已缓存 0 页，失败 1 页'))
    await ctx.click('重试下载')
    assert.ok(ctx.button('立即阅读'), 'retry did not finish')
    assert.deepEqual(ctx.rec.downloads, ['one', 'one'])
    assert.equal(ctx.rec.imports.length, 1)
    assert.equal(ctx.rec.importOptions[0].coverDataUrl, DETAIL_COVER)
  })

  test(`discovery #91 ${platform.name}: a stale detail response does not replace a reopened preview`, async (t) => {
    const stale = Promise.withResolvers()
    const ctx = setupDiscover(t, {
      items: [
        { sourceId: 'custom:test', sourceName: 'Demo', title: 'One', url: 'https://example.org/one' },
        { sourceId: 'custom:test', sourceName: 'Demo', title: 'Two', url: 'https://example.org/two' }
      ],
      previews: {
        'https://example.org/one': stale.promise,
        'https://example.org/two': { title: 'Two', coverUrl: undefined, chapterCount: 1, chapters: [{ id: 'c2', title: 'Second chapter' }] }
      }
    })
    await ctx.render({ active: true })
    assert.ok(document.querySelectorAll(platform.card).length === 2, 'cards not shown')
    await ctx.clickSelector(platform.card, 0)
    await ctx.clickSelector('button[aria-label="关闭"]')
    await ctx.clickSelector(platform.card, 1)
    assert.ok(document.querySelector('[role="dialog"]')?.textContent.includes('Second chapter'), 'second preview not shown')
    await act(async () => {
      stale.resolve({ title: 'Stale', coverUrl: 'https://example.org/stale.png', chapterCount: 1, chapters: [{ id: 'c1', title: 'Stale chapter' }] })
    })
    const dialog = document.querySelector('[role="dialog"]').textContent
    assert.ok(dialog.includes('Second chapter'))
    assert.ok(!dialog.includes('Stale'))
    assert.ok(!ctx.rec.covers.includes('https://example.org/stale.png'))
  })

  test(`discovery fallback ${platform.name}: a Suwayomi-only library browses the server and imports through Suwayomi`, async (t) => {
    const ctx = setupDiscover(t, {
      custom: [],
      suwayomiServers: [suwayomiServer],
      suwayomiSources: [{ id: 'src1', name: 'Src1', displayName: 'Src1', lang: 'en', supportsLatest: true }],
      detailCover: 'https://suwa.example/detail.png'
    })
    await ctx.render({ active: true })
    assert.ok(ctx.rec.suwaCalls.length > 0, 'suwayomi browse not requested')
    assert.ok(document.querySelector(platform.card), 'suwayomi card not shown')
    await ctx.clickSelector(platform.card)
    assert.ok(ctx.button('加入书架') && !ctx.button('加入书架').disabled, 'import not enabled')
    await ctx.click('加入书架')
    assert.ok(ctx.rec.imports.length === 1, 'import not called')
    assert.deepEqual(ctx.rec.previews[0], ['https://suwa.example/series/1', 'builtin:suwayomi', { authScopeId: 'suwayomi-srv:s1' }])
    assert.deepEqual(ctx.rec.imports[0], ['https://suwa.example/series/1', 'builtin:suwayomi'])
    assert.equal(ctx.rec.importOptions[0].authScopeId, 'suwayomi-srv:s1')
    assert.equal(ctx.rec.importOptions[0].suwayomiServerId, 's1')
    assert.ok(ctx.rec.suwaThumbs.some(([serverId, url]) => serverId === 's1' && url === 'https://suwa.example/cover.png'))
    assert.ok(ctx.rec.suwaThumbs.some(([serverId, url]) => serverId === 's1' && url === 'https://suwa.example/detail.png'))
  })

  test(`discovery fallback ${platform.name}: an OPDS-only library browses the catalog without OpenSearch`, async (t) => {
    const ctx = setupDiscover(t, { custom: [], opdsLibraries: [library] })
    const reported = []
    await ctx.render({ active: true, onOpdsLibrariesChanged: (libs) => reported.push(libs) })
    assert.ok(ctx.rec.opds.some(([id, url]) => id === 'library1' && url === 'https://example.org/root'), 'catalog not browsed')
    assert.equal(reported.at(-1)?.[0]?.id, 'library1')
    assert.equal(ctx.rec.calls.length, 0)
    assert.equal(document.querySelector(platform.searchInput).disabled, true)
    assert.equal(document.querySelector('button[aria-label="刷新"]').disabled, false)
  })

  test(`discovery focus ${platform.name}: a focus target selects the OPDS library over a regular source`, async (t) => {
    const ctx = setupDiscover(t, { opdsLibraries: [library] })
    await ctx.render({ active: true, focusTarget: { targetId: 'opds:library1', nonce: 1 } })
    assert.ok(ctx.rec.opds.some(([id]) => id === 'library1'), 'focus target did not browse OPDS')
  })

  test(`discovery #89 ${platform.name}: removing the selected plugin falls back to the regular source`, async (t) => {
    const ctx = setupDiscover(t, { plugins: [pluginSource] })
    await ctx.render({ active: true, pluginRevision: 0, focusTarget: { targetId: 'plugin:example', nonce: 1 } })
    assert.ok(ctx.rec.calls.some(([id]) => id === 'plugin:example'), 'plugin source not selected')
    ctx.state.plugins.length = 0
    await ctx.render({ pluginRevision: 1 })
    assert.ok(ctx.rec.calls.at(-1)?.[0] === 'custom:test', 'selection did not fall back to custom source')
  })

  test(`discovery #89 ${platform.name}: hiding the view hides the source manager until it is shown again`, async (t) => {
    const ctx = setupDiscover(t)
    await ctx.render({ active: true })
    await ctx.clickSelector(platform.manage)
    assert.ok(document.querySelector('[role="dialog"]'), 'manager not opened')
    await ctx.render({ active: false })
    assert.equal(document.querySelector('[role="dialog"]'), null)
    await ctx.render({ active: true })
    assert.ok(document.querySelector('[role="dialog"]'))
  })

  test(`discovery #89 ${platform.name}: removing a plugin never broadcasts its scoped search`, async (t) => {
    const ctx = setupDiscover(t, { plugins: [pluginSource] })
    const searches = []
    window.api.searchComicSources = async (...args) => {
      searches.push(args)
      return { pages: [{ items: ctx.state.items, page: args[2], hasNextPage: true }], errors: [] }
    }
    await ctx.render({ focusTarget: { targetId: pluginSource.id, nonce: 1 } })
    await typeSearch('scoped')
    await act(async () => {
      document.querySelector(platform.searchInput).closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    })
    await ctx.click('下一页')
    await ctx.render({ active: false })
    ctx.state.plugins.length = 0
    await ctx.render({ pluginRevision: 1, active: true })
    assert.deepEqual(searches, [['scoped', pluginSource.id, 1], ['scoped', pluginSource.id, 2]])
    assert.equal(document.querySelector(platform.searchInput).value, '')
    assert.deepEqual(ctx.rec.calls.at(-1), [customSource.id, 'hot', 1])
  })

  test(`discovery #89 ${platform.name}: known OPDS library opens even if initial source loading fails`, async (t) => {
    const ctx = setupDiscover(t, { opdsLibraries: [library] })
    const list = window.api.listComicSources
    window.api.listComicSources = async () => {
      throw new Error('sources unavailable')
    }
    await ctx.render({ externalOpdsLibraries: [library], focusTarget: { targetId: `opds:${library.id}`, nonce: 1 } })
    assert.match(document.body.textContent, /sources unavailable/)
    assert.deepEqual(ctx.rec.opds, [[library.id, library.catalogUrl]])
    window.api.listComicSources = list
    await ctx.click('重试')
    assert.doesNotMatch(document.body.textContent, /sources unavailable/)
    assert.ok(ctx.button('Series A'))
    assert.equal(ctx.rec.opds.length, 1)
  })

  test(`discovery search ${platform.name}: typed search runs, clear restores browse, and a source switch drops the query`, async (t) => {
    const ctx = setupDiscover(t, { opdsLibraries: [library] })
    const searches = []
    window.api.searchComicSources = async (...args) => {
      searches.push(args)
      return { pages: [], errors: [] }
    }
    await ctx.render({ active: true })
    await typeSearch('sample')
    await act(async () => {
      document.querySelector(platform.searchInput).closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    })
    assert.deepEqual(searches, [['sample', null, 1]])
    await ctx.clickSelector('button[aria-label="清空搜索"]')
    assert.equal(document.querySelector(platform.searchInput).value, '')
    assert.ok(document.querySelector(platform.card))
    await typeSearch('again')
    assert.equal(document.querySelector(platform.searchInput).value, 'again')
    await ctx.render({ focusTarget: { targetId: 'opds:library1', nonce: 1 } })
    assert.equal(document.querySelector(platform.searchInput).value, '')
  })

  test(`discovery #89 ${platform.name}: a source saved in the manager is selected and browsed`, async (t) => {
    const ctx = setupDiscover(t)
    window.api.importCustomComicSourcesFromJson = async () => {
      const next = { ...customSource, id: 'custom:second', name: 'Second' }
      ctx.state.custom.push(next)
      return { imported: [next], updated: [], skipped: [] }
    }
    await ctx.render({ active: true })
    await ctx.clickSelector(platform.manage)
    for (const label of ['添加', '自定义规则', '规则代码', '示例模板', '保存']) await ctx.click(label)
    assert.deepEqual(ctx.rec.calls.at(-1), ['custom:second', 'hot', 1])
  })

  test(`discovery #89 ${platform.name}: a plugin revision during the first source load is applied once the load settles`, async (t) => {
    const ctx = setupDiscover(t, { custom: [], opdsLibraries: [library] })
    const first = Promise.withResolvers()
    let attempts = 0
    window.api.listComicSources = async () => (++attempts === 1 ? first.promise : [pluginSource])
    await ctx.render({ active: true, pluginRevision: 0 })
    await ctx.render({ pluginRevision: 1 })
    await act(async () => {
      first.resolve([customSource])
    })
    assert.equal(document.querySelector(platform.pill).textContent, '2')
    assert.deepEqual(ctx.rec.calls, [[pluginSource.id, 'hot', 1]])
    assert.equal(attempts, 2)
    assert.deepEqual(ctx.rec.opds, [])
  })

  test(`discovery #89 ${platform.name}: retry after a failed first source load lists sources again`, async (t) => {
    const ctx = setupDiscover(t)
    let attempts = 0
    window.api.listComicSources = async () => {
      if (++attempts === 1) throw new Error('source error')
      return [customSource]
    }
    await ctx.render({ active: true })
    assert.match(document.body.textContent, /source error/)
    await ctx.click('重试')
    assert.equal(attempts, 2)
    assert.ok(document.querySelector(platform.card))
  })

  test(`discovery #91 ${platform.name}: preview fetches the detail cover when the same list cover failed to load`, async (t) => {
    const url = 'https://example.org/same.png'
    const ctx = setupDiscover(t, {
      detailCover: url,
      items: [{ sourceId: 'custom:test', sourceName: 'Demo', title: 'One', url: 'https://example.org/one', coverUrl: url }]
    })
    let attempts = 0
    window.api.fetchComicSourceThumbnail = async () => (++attempts === 1 ? null : DETAIL_COVER)
    await ctx.render({ active: true })
    await ctx.clickSelector(platform.card)
    assert.equal(document.querySelector(platform.previewCover)?.getAttribute('src'), DETAIL_COVER)
  })

  test(`discovery #89 ${platform.name}: a manager refresh failure is reported inside the source manager`, async (t) => {
    const ctx = setupDiscover(t)
    await ctx.render({ active: true })
    await ctx.clickSelector(platform.manage)
    window.api.importCustomComicSourcesFromJson = async () => ({ imported: [customSource], updated: [], skipped: [] })
    window.api.listComicSources = async () => {
      throw new Error('Catalog failed')
    }
    for (const label of ['添加', '自定义规则', '规则代码', '示例模板', '保存']) await ctx.click(label)
    assert.match(document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? '', /Catalog failed/)
  })

  test(`discovery #89 ${platform.name}: an OPDS-only view stays refreshable when the plugin list fails`, async (t) => {
    const ctx = setupDiscover(t, { custom: [], opdsLibraries: [library] })
    await ctx.render({ active: true })
    const before = ctx.rec.opds.length
    window.api.listComicSources = async () => {
      throw new Error('Catalog failed')
    }
    await ctx.render({ pluginRevision: 1 })
    assert.match(document.body.textContent, /Catalog failed/)
    await ctx.clickSelector('button[aria-label="刷新"]')
    assert.equal(ctx.rec.opds.length, before + 1)
  })

  test(`discovery #88 ${platform.name}: a shelf refresh failure after a successful import keeps the series and skips the download`, async (t) => {
    const ctx = setupDiscover(t)
    await ctx.render({ onImported: async () => {
      throw new Error('library failed')
    } })
    await ctx.clickSelector(platform.card)
    await ctx.click('加入书架')
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /书架刷新失败/)
    assert.equal(ctx.button('重试下载'), undefined)
    assert.ok(ctx.button('立即阅读'))
    assert.deepEqual(ctx.rec.downloads, [])
  })

  test(`discovery fallback ${platform.name}: a slow Suwayomi cover loads the preview cover from the server when no detail cover exists`, async (t) => {
    const ctx = setupDiscover(t, {
      custom: [],
      suwayomiServers: [suwayomiServer],
      suwayomiSources: [{ id: 'src1', name: 'Src1', displayName: 'Src1', lang: 'en', supportsLatest: true }]
    })
    const slow = Promise.withResolvers()
    window.api.fetchSuwayomiThumbnail = (serverId, url) => {
      ctx.rec.suwaThumbs.push([serverId, url])
      return ctx.rec.suwaThumbs.length === 1 ? slow.promise : Promise.resolve(null)
    }
    await ctx.render({ active: true })
    await ctx.clickSelector(platform.card)
    await act(async () => {
      slow.resolve(LIST_COVER)
    })
    assert.equal(document.querySelector(platform.previewCover)?.getAttribute('src'), LIST_COVER)
    assert.deepEqual(ctx.rec.suwaThumbs, [['s1', 'https://suwa.example/cover.png']])
  })

  test(`OPDS ${platform.name} cancels an offline download and ignores progress from other documents`, async (t) => {
    const pending = Promise.withResolvers()
    const ctx = setupOpds(t)
    const cancelled = []
    window.api.downloadComicChapters = () => pending.promise
    window.api.cancelComicDownload = async (id) => {
      cancelled.push(id)
      pending.resolve({ cached: 1, failed: 0, cancelled: true })
    }
    await ctx.render()
    await ctx.click('Series A')
    await ctx.click('加入并离线下载')
    await act(async () => {
      for (const notify of ctx.listeners) {
        notify({ docId: 'A', completedPages: 1, totalPages: 3 })
        notify({ docId: 'B', completedPages: 2, totalPages: 3 })
      }
    })
    assert.match(document.body.textContent, /1\s*\/\s*3/)
    assert.doesNotMatch(document.body.textContent, /2\s*\/\s*3/)
    await ctx.click('取消下载')
    assert.deepEqual(cancelled, ['A'])
    assert.ok(ctx.button('重试下载'))
    assert.equal(ctx.listeners.size, 0)
    assert.equal(ctx.rec.notices.includes('已离线下载'), false)
  })

  if (platform.name === 'mobile') {
    test(`discovery #89 ${platform.name}: the native back handler follows the source manager while the view is shown`, async (t) => {
      const ctx = setupDiscover(t)
      const native = await vite.ssrLoadModule('/src/mobile/nativeBridge.ts')
      native.installMobileApi()
      t.after(() => {
        delete window.__MOONBEAM_HANDLE_BACK__
      })
      await ctx.render({ active: true })
      await ctx.clickSelector(platform.manage)
      assert.ok(document.querySelector('[role="dialog"]'))
      await ctx.render({ active: false })
      assert.equal(window.__MOONBEAM_HANDLE_BACK__(), false)
      await ctx.render({ active: true })
      let handled
      await act(async () => {
        handled = window.__MOONBEAM_HANDLE_BACK__()
      })
      assert.equal(handled, true)
      assert.equal(document.querySelector('[role="dialog"]'), null)
    })
  }
}
