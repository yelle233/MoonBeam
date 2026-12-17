import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { createServer } from 'vite'

function createModuleLoader() {
  return createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'electron') return '\0test-electron'
        return null
      },
      load(id) {
        if (id === '\0test-electron') {
          return 'export const safeStorage = { isEncryptionAvailable: () => false }; export const nativeImage = {}; export const net = null;'
        }
        return null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
}

test('comicSort performs numeric natural sorting, filters unsafe entries, and groups multi-chapter directories', async () => {
  const server = await createModuleLoader()
  try {
    const {
      compareComicPaths,
      buildComicStructure,
      guessComicMime,
      isSafeComicEntryPath
    } = await server.ssrLoadModule('/src/shared/comicSort.ts')

    assert.equal(guessComicMime('001.JPG'), 'image/jpeg')
    assert.equal(guessComicMime('spread.webp'), 'image/webp')
    assert.equal(guessComicMime('notes.txt'), null)
    assert.equal(isSafeComicEntryPath('__MACOSX/._001.jpg'), false)
    assert.equal(isSafeComicEntryPath('.hidden/001.jpg'), false)
    assert.equal(isSafeComicEntryPath('../escape.png'), false)
    assert.equal(isSafeComicEntryPath('C:\\comic\\01.jpg'), false)
    assert.equal(isSafeComicEntryPath('第2话/10.png'), true)

    const unsorted = [
      '第10话/10.jpg',
      '第2话/10.jpg',
      '第2话/2.jpg',
      '第2话/1.jpg',
      '第10话/2.jpg'
    ]
    assert.deepEqual([...unsorted].sort(compareComicPaths), [
      '第2话/1.jpg',
      '第2话/2.jpg',
      '第2话/10.jpg',
      '第10话/2.jpg',
      '第10话/10.jpg'
    ])

    const structured = buildComicStructure(
      [
        { relPath: '第10话/10.jpg', mime: 'image/jpeg' },
        { relPath: '第2话/2.jpg', mime: 'image/jpeg' },
        { relPath: '第2话/1.jpg', mime: 'image/jpeg' }
      ],
      (entry) => ({ kind: 'file', relPath: `pages/${entry.relPath}` })
    )
    assert.equal(structured.chapters.length, 2)
    assert.deepEqual(
      structured.chapters.map((c) => ({ title: c.title, startPage: c.startPage, pageCount: c.pageCount })),
      [
        { title: '第2话', startPage: 1, pageCount: 2 },
        { title: '第10话', startPage: 3, pageCount: 1 }
      ]
    )
    assert.equal(structured.pages[0].index, 1)
    assert.equal(structured.pages[2].chapterId, structured.chapters[1].id)

    // Single wrapper folder collapses into 1 implicit chapter
    const flat = buildComicStructure(
      [
        { relPath: 'OneVolume/002.png', mime: 'image/png' },
        { relPath: 'OneVolume/001.png', mime: 'image/png' }
      ],
      (entry) => ({ kind: 'file', relPath: entry.relPath })
    )
    assert.equal(flat.chapters.length, 1)
    assert.equal(flat.pages.map((p) => p.name).join(','), '001.png,002.png')
  } finally {
    await server.close()
  }
})

test('comicLayout builds strip/single/double spreads, isolates wide spreads, and maps RTL/LTR steps', async () => {
  const server = await createModuleLoader()
  try {
    const {
      detectWideSpread,
      inferDefaultComicPrefs,
      buildComicSpreads,
      findSpreadIndexForPage,
      stepComicSpread
    } = await server.ssrLoadModule('/src/shared/comicLayout.ts')
    const {
      getStoredComicPrefs,
      resolveComicPrefs,
      saveComicPrefs
    } = await server.ssrLoadModule('/src/renderer/src/engine/comicPrefs.ts')

    assert.equal(detectWideSpread(1600, 1200), true)
    assert.equal(detectWideSpread(800, 1200), false)
    assert.equal(detectWideSpread(0, 100), false)
    assert.equal(detectWideSpread(undefined, 100), false)

    assert.equal(inferDefaultComicPrefs([{ width: 800, height: 3000 }, { width: 800, height: 2400 }]).mode, 'strip')
    assert.equal(inferDefaultComicPrefs([{ width: 900, height: 1300 }]).mode, 'single')
    assert.deepEqual(inferDefaultComicPrefs([]), {
      mode: 'single',
      direction: 'rtl',
      singleCover: true,
      fitMode: 'contain'
    })

    const pages = [
      { index: 1, chapterId: 'ch-1', name: '01.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p1' } },
      { index: 2, chapterId: 'ch-1', name: '02.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p2' } },
      { index: 3, chapterId: 'ch-1', name: '03.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p3' } },
      { index: 4, chapterId: 'ch-1', name: '04_wide.jpg', mime: 'image/jpeg', width: 1800, height: 1300, locator: { kind: 'file', relPath: 'p4' } },
      { index: 5, chapterId: 'ch-1', name: '05.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p5' } },
      { index: 6, chapterId: 'ch-1', name: '06.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p6' } }
    ]

    assert.deepEqual(buildComicSpreads([], { mode: 'double', direction: 'rtl', singleCover: true }), [])
    assert.equal(buildComicSpreads(pages, { mode: 'single', direction: 'rtl', singleCover: true }).length, 6)

    const rtlSpreads = buildComicSpreads(pages, { mode: 'double', direction: 'rtl', singleCover: true })
    assert.deepEqual(
      rtlSpreads.map((s) => s.displayPages.map((p) => p.index)),
      [[1], [3, 2], [4], [6, 5]]
    )
    assert.equal(findSpreadIndexForPage(rtlSpreads, 3), 1)
    assert.equal(stepComicSpread(2, 'left', rtlSpreads, 'rtl'), 4)
    assert.equal(stepComicSpread(4, 'right', rtlSpreads, 'rtl'), 2)
    assert.equal(stepComicSpread(1, 'next', rtlSpreads, 'rtl'), 2)
    assert.equal(stepComicSpread(1, 'prev', rtlSpreads, 'rtl'), 1)

    const ltrSpreads = buildComicSpreads(pages, { mode: 'double', direction: 'ltr', singleCover: false })
    assert.deepEqual(
      ltrSpreads.map((s) => s.displayPages.map((p) => p.index)),
      [[1, 2], [3], [4], [5, 6]]
    )
    assert.equal(stepComicSpread(1, 'right', ltrSpreads, 'ltr'), 3)
    assert.equal(stepComicSpread(5, 'right', ltrSpreads, 'ltr'), 5)

    const origLS = globalThis.localStorage
    const store = new Map()
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) }
    }
    try {
      assert.equal(getStoredComicPrefs('c1'), null)
      const initial = resolveComicPrefs('c1', [{ width: 800, height: 2200 }])
      assert.equal(initial.mode, 'strip')
      saveComicPrefs('c1', { mode: 'double', direction: 'ltr', singleCover: false, fitMode: 'contain' })
      assert.deepEqual(resolveComicPrefs('c1', [{ width: 800, height: 2200 }]), {
        mode: 'double',
        direction: 'ltr',
        singleCover: false,
        fitMode: 'contain'
      })

      // Invalid/corrupted stored JSON falls back cleanly
      store.set('moonbeam:comic-prefs:v1', '{bad json')
      assert.equal(getStoredComicPrefs('c1'), null)
      store.set('moonbeam:comic-prefs:v1', JSON.stringify({ c1: { mode: 'invalid' } }))
      assert.equal(getStoredComicPrefs('c1'), null)
    } finally {
      if (origLS === undefined) delete globalThis.localStorage
      else globalThis.localStorage = origLS
    }
  } finally {
    await server.close()
  }
})
