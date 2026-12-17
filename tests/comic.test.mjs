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
