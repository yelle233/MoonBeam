import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import katex from 'katex'
import { marked } from 'marked'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { createServer } from 'vite'

async function importTypeScript(relativePath) {
  const source = fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
}

function createSettingsTestServer() {
  return createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-safe-storage',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
      load(id) {
        return id === '\0test-electron'
          ? 'export const safeStorage = { isEncryptionAvailable: () => false }'
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
}

test('Unsaved model providers never inherit another provider credential', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-provider-'))
  const originalFetch = globalThis.fetch
  const requests = []
  try {
    const { SettingsStore } = await server.ssrLoadModule('/src/main/settings.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const store = new SettingsStore(path.join(root, 'settings.json'))
    store.saveSettings({ apiKey: 'saved-provider-secret' })
    const gateway = new LlmGateway(store, root)
    globalThis.fetch = async (url, options) => {
      requests.push({ url, ...options })
      return new Response(JSON.stringify({ data: [{ id: 'test-model' }] }), { status: 200 })
    }

    assert.equal(store.getRuntimeConfig().apiKey, 'saved-provider-secret')
    assert.equal(store.getRuntimeConfig('openai').apiKey, 'saved-provider-secret')
    const unknown = store.getRuntimeConfig('custom-unsaved')
    assert.equal(unknown.apiKey, '')
    assert.equal(unknown.baseUrl, '')
    assert.equal(unknown.model, '')
    assert.equal(unknown.fastModel, '')

    for (const call of [gateway.testConnection.bind(gateway), gateway.fetchModels.bind(gateway)]) {
      const blocked = await call({ providerId: 'custom-unsaved', baseUrl: 'https://other.example/v1' })
      assert.equal(blocked.ok, false)
      assert.equal(requests.length, 0)
      const local = await call({ providerId: 'custom-unsaved', baseUrl: 'http://127.0.0.1:1234/v1' })
      assert.equal(local.ok, true)
      assert.equal(requests.at(-1).headers.Authorization, undefined)
      if (requests.at(-1).method === 'POST') assert.equal(JSON.parse(requests.at(-1).body).model, '')
      const explicit = await call({ providerId: 'custom-unsaved', baseUrl: 'https://other.example/v1', apiKey: 'new-secret', model: 'new-model' })
      assert.equal(explicit.ok, true)
      assert.equal(requests.at(-1).headers.Authorization, 'Bearer new-secret')
      if (requests.at(-1).method === 'POST') assert.equal(JSON.parse(requests.at(-1).body).model, 'new-model')
      const saved = await call({ providerId: 'openai' })
      assert.equal(saved.ok, true)
      assert.equal(requests.at(-1).headers.Authorization, 'Bearer saved-provider-secret')
      const cleared = await call({ providerId: 'openai', baseUrl: 'http://localhost:1234/v1', clearApiKey: true })
      assert.equal(cleared.ok, true)
      assert.equal(requests.at(-1).headers.Authorization, undefined)
      requests.length = 0
    }

    globalThis.fetch = async () => { throw new Error('network unavailable') }
    assert.equal((await gateway.testConnection({ providerId: 'openai' })).ok, false)
    assert.equal((await gateway.fetchModels({ providerId: 'openai' })).ok, false)
    assert.equal(store.getRuntimeConfig('custom-unsaved').apiKey, '')
    assert.equal(store.getRuntimeConfig('openai').apiKey, 'saved-provider-secret')
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Remote Ollama and LM Studio settings expose the API key input', async () => {
  const server = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { SettingsModal } = await server.ssrLoadModule('/src/renderer/src/components/SettingsModal.tsx')
    const render = (id, baseUrl, hasApiKey = false) => renderToStaticMarkup(createElement(SettingsModal, {
      open: true,
      onClose: () => {},
      onSave: async () => {},
      settings: {
        activeProviderId: id,
        modelProviders: [{ id, label: id, baseUrl, model: 'model', fastModel: 'model', hasApiKey, apiKeyPreview: 'masked', builtin: true }],
        searchProvider: 'duckduckgo', searxngUrl: '', closeBehavior: 'tray', customPrompts: {}, temperature: 0.5, maxTokens: null
      }
    }))
    for (const id of ['ollama', 'lmstudio']) {
      for (const baseUrl of ['http://192.168.1.20:11434/v1', 'https://model.example/v1']) {
        assert.match(render(id, baseUrl), /type="password"/, `${id} remote URL needs a key field`)
        const saved = render(id, baseUrl, true)
        assert.match(saved, /type="password"/, `${id} saved remote key must remain editable`)
        assert.match(saved, /masked/, `${id} saved key preview remains visible`)
        assert.match(saved, /清除此服务商已保存的 API Key/, `${id} saved key can be cleared`)
      }
      for (const baseUrl of ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://[::1]:1234/v1']) {
        assert.doesNotMatch(render(id, baseUrl), /type="password"/, `${id} local URL remains keyless`)
      }
    }
    assert.match(render('openai', 'http://localhost:1234/v1'), /type="password"/)
  } finally {
    await server.close()
  }
})

test('Renaming a document persists only the title and keeps its reading history and related records', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-rename-'))
  const dbPath = path.join(root, 'library.db')
  let library = new LibraryDatabase(dbPath, root)
  try {
    library.insertDocument({
      id: 'doc', title: '2405.12345', format: 'pdf', filePath: 'files/paper.pdf', fileHash: 'hash'
    })
    library.updateScrollPos('doc', 820, 4, 50)
    library.updateOutline('doc', '# Existing outline')
    library.markDocumentOpened('doc')
    library.setDocumentFavorite('doc', true)
    const png = Uint8Array.of(1, 2, 3)
    const coverId = library.setDocumentCover('doc', png)
    const note = library.createNote({ docId: 'doc', contentMd: 'Existing note' })
    const session = library.createChatSession('doc')
    const message = library.addChatMessage({ sessionId: session.id, role: 'user', content: 'Existing question' })
    const recordedSession = library.getChatSession(session.id)
    const start = new Date(2026, 8, 1, 12).getTime()
    library.recordReadingInterval('doc', start, start + 5000)
    const before = library.getDocument('doc')

    assert.throws(() => library.renameDocument('doc', ' \t\n '), /标题不能为空/)
    assert.throws(() => library.renameDocument('doc', null), /标题不能为空/)
    assert.throws(() => library.renameDocument('missing', 'New title'), /找不到文档/)
    assert.deepEqual(library.getDocument('doc'), before)
    assert.equal(library.renameDocument('doc', '  阅读笔记: Attention  '), '阅读笔记: Attention')
    library.close()
    library = null

    library = new LibraryDatabase(dbPath, root)
    const renamed = { ...before, title: '阅读笔记: Attention' }
    assert.deepEqual(library.listDocuments(), [renamed])
    assert.deepEqual(library.findDocumentByHash('hash'), renamed)
    assert.deepEqual(library.readDocumentCover('doc', coverId), png)
    assert.deepEqual(library.listNotes('doc'), [note])
    assert.deepEqual(library.getChatSession(session.id), recordedSession)
    assert.deepEqual(library.listChatMessages(session.id), [message])
    assert.deepEqual(library.listReadingDays('2026-09'), [
      { day: '2026-09-01', docId: 'doc', title: renamed.title, durationMs: 5000 }
    ])
  } finally {
    library?.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Existing libraries preserve reading position and persist progress, covers, and favorites', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-bookshelf-'))
  const dbPath = path.join(root, 'library.db')
  let library
  try {
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`CREATE TABLE documents (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, format TEXT NOT NULL, file_path TEXT,
      file_hash TEXT, outline_md TEXT, last_scroll_pos REAL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    ); INSERT INTO documents VALUES ('doc', 'Paper', 'pdf', 'files/doc.pdf', 'hash', NULL, 320, 1, 1);`)
    legacy.close()

    library = new LibraryDatabase(dbPath, root)
    assert.equal(library.getDocument('doc').lastScrollPos, 320)
    assert.equal(library.getDocument('doc').lastPdfPage, 1)
    assert.equal(library.getDocument('doc').readingPercent, null)
    assert.equal(library.getDocument('doc').isFavorite, false)
    assert.equal(library.listDocuments()[0].coverId, null)
    library.updateScrollPos('doc', 820, 4, 50)
    library.updateScrollPos('doc', 920, 4)
    const firstCover = library.setDocumentCover('doc', Uint8Array.of(1, 2))
    const secondCover = library.setDocumentCover('doc', Uint8Array.of(3, 4))
    assert.notEqual(firstCover, secondCover)
    assert.equal(library.readDocumentCover('doc', firstCover), null)
    const beforeFavorite = library.getDocument('doc').updatedAt
    library.setDocumentFavorite('doc', true)
    assert.equal(library.getDocument('doc').updatedAt, beforeFavorite)
    library.close()
    library = null

    library = new LibraryDatabase(dbPath, root)
    const [doc] = library.listDocuments()
    assert.equal(doc.coverId, secondCover)
    assert.equal(doc.lastScrollPos, 920)
    assert.equal(doc.lastPdfPage, 4)
    assert.equal(doc.readingPercent, 50)
    assert.equal(doc.isFavorite, true)
    library.setDocumentFavorite('doc', false)
    assert.equal(library.getDocument('doc').isFavorite, false)
    library.updateScrollPos('doc', 0, 1, 0)
    assert.equal(library.getDocument('doc').readingPercent, 0)
    assert.deepEqual(library.readDocumentCover('doc', secondCover), Uint8Array.of(3, 4))
    library.resetDocumentCover('doc')
    assert.equal(library.getDocument('doc').coverId, null)
    assert.equal(library.readDocumentCover('doc', secondCover), null)
    const finalCover = library.setDocumentCover('doc', Uint8Array.of(5))
    library.deleteDocument('doc')
    assert.equal(library.readDocumentCover('doc', finalCover), null)
  } finally {
    library?.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Reading percentages use available scroll distance or PDF page count', async () => {
  const { calculateReadingPercent, getScrollReadingPercent } = await importTypeScript(
    '../src/renderer/src/engine/readingPercent.ts'
  )
  assert.equal(getScrollReadingPercent({ scrollTop: 0, scrollHeight: 1600, clientHeight: 600 }), 0)
  assert.equal(getScrollReadingPercent({ scrollTop: 500, scrollHeight: 1600, clientHeight: 600 }), 50)
  assert.equal(getScrollReadingPercent({ scrollTop: 999.8, scrollHeight: 1600, clientHeight: 600 }), 100)
  assert.equal(getScrollReadingPercent({ scrollTop: 0, scrollHeight: 600, clientHeight: 600 }), 100)
  assert.equal(calculateReadingPercent(2, 4), 50)
  assert.equal(calculateReadingPercent(1, 3), 33)
  assert.equal(calculateReadingPercent(11, 10), 100)
})

test('Reading resumes at the saved position when unchanged and follows progress after reflow', async () => {
  const { getRestoredScrollTop } = await importTypeScript('../src/renderer/src/engine/readingPercent.ts')
  const stage = (scrollHeight) => ({ scrollHeight, clientHeight: 600 })
  assert.equal(getRestoredScrollTop(stage(1600), 518, 52), 518)
  assert.equal(getRestoredScrollTop(stage(1100), 518, 52), 260)
  assert.equal(getRestoredScrollTop(stage(2600), 518, 52), 1040)
  assert.equal(getRestoredScrollTop(stage(1600), 0, 100), 0)
  assert.equal(getRestoredScrollTop(stage(1600), 900, null), 900)
  assert.equal(getRestoredScrollTop(stage(1600), 1200, null), 1000)
})

test('SQLite schema, FTS5 triggers, notes anchors, chat, and cascade delete', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bandu-test-'))
  try {
    const dbPath = path.join(tmpRoot, 'library.db')
    const capturesDir = path.join(tmpRoot, 'captures')
    fs.mkdirSync(capturesDir, { recursive: true })

    const db = new DatabaseSync(dbPath)
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        format TEXT NOT NULL,
        file_path TEXT,
        file_hash TEXT,
        outline_md TEXT,
        last_scroll_pos REAL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE doc_chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        page_number INTEGER,
        heading_path TEXT,
        content TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE doc_chunks_fts USING fts5(
        content,
        content='doc_chunks',
        content_rowid='rowid'
      );
      CREATE TRIGGER doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
      END;
      CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        anchor_json TEXT,
        quote_text TEXT,
        image_path TEXT,
        highlight_color TEXT DEFAULT 'amber',
        content_md TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        quote_text TEXT,
        image_path TEXT,
        sources_json TEXT,
        created_at INTEGER NOT NULL
      );
    `)

    const now = Date.now()
    db.prepare(
      'INSERT INTO documents (id, title, format, file_path, file_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'Attention Paper', 'pdf', 'files/doc-1.pdf', 'abc123', now, now)

    db.prepare(
      'INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('c-1', 'doc-1', 0, 1, '第 1 页', 'Scaled Dot-Product Attention divides by sqrt(d_k).')
    db.prepare(
      'INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('c-2', 'doc-1', 1, 2, '第 2 页', 'Positional encoding uses sine and cosine waves.')

    const ftsHits = db
      .prepare(
        `SELECT dc.* FROM doc_chunks_fts fts
         JOIN doc_chunks dc ON dc.rowid = fts.rowid
         WHERE dc.doc_id = ? AND doc_chunks_fts MATCH ?`
      )
      .all('doc-1', '"Attention"')
    assert.equal(ftsHits.length, 1)
    assert.equal(ftsHits[0].id, 'c-1')

    const anchor = {
      kind: 'pdf',
      pageNumber: 1,
      rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.08 }],
      imagePath: 'captures/cap-1.png'
    }
    db.prepare(
      'INSERT INTO notes (id, doc_id, anchor_json, quote_text, image_path, highlight_color, content_md, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('n-1', 'doc-1', JSON.stringify(anchor), 'Attention(Q,K,V)', 'captures/cap-1.png', 'green', '核心公式拆解', now, now)

    db.prepare(
      'INSERT INTO chat_messages (id, doc_id, role, content, sources_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('m-1', 'doc-1', 'assistant', '参考解释', JSON.stringify([{ title: 'Paper', url: 'https://arxiv.org', snippet: 'ok' }]), now)

    // Verify cascade delete removes chunks, FTS index, notes, and chat messages
    db.prepare('DELETE FROM documents WHERE id = ?').run('doc-1')
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM doc_chunks').get().c, 0)
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM notes').get().c, 0)
    assert.equal(db.prepare('SELECT COUNT(*) as c FROM chat_messages').get().c, 0)
    assert.equal(
      db.prepare('SELECT * FROM doc_chunks_fts WHERE doc_chunks_fts MATCH ?').all('"Attention"').length,
      0
    )

    db.close()
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Markdown + KaTeX math protection preserves underscores and asterisks', () => {
  const md = 'Let $a_1 * b_2$ be inline and:\n\n$$\n\\text{Attention}(Q,K,V) = \\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V\n$$'
  const mathTokens = []
  let text = md
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex) => {
      const p = `@@BANDU_MATH_${mathTokens.length}@@`
      mathTokens.push({ p, tex: tex.trim(), display: true })
      return `\n\n${p}\n\n`
    })
    .replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g, (_m, tex) => {
      const p = `@@BANDU_MATH_${mathTokens.length}@@`
      mathTokens.push({ p, tex: tex.trim(), display: false })
      return p
    })

  let html = marked.parse(text)
  for (const t of mathTokens) {
    const rendered = katex.renderToString(t.tex, { displayMode: t.display, throwOnError: false })
    html = html.replace(t.p, () => rendered)
  }

  assert.ok(html.includes('katex'), 'KaTeX markup should be present')
  assert.ok(!html.includes('<em>'), 'Underscores/asterisks inside math must not become <em> tags')
  assert.ok(!html.includes('@@BANDU_MATH_'), 'No unreplaced math placeholders should remain')
})

test('DocSite cards and continue reading use the same format and percentage labels', async () => {
  const { parseHTML } = await import('linkedom')
  const server = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    plugins: [{ name: 'omit-pdf-cover', enforce: 'pre',
      resolveId(id) { return id === '../engine/bookCover' ? '\0book-cover' : null },
      load(id) { return id === '\0book-cover' ? 'export const getPdfCover = () => null' : null }
    }],
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { Bookshelf } = await server.ssrLoadModule('/src/renderer/src/components/Bookshelf.tsx')
    const site = { id: 'opened', title: 'Guide', format: 'html', lastOpenedAt: 1, pageCount: 4, readyCount: 4, readPages: 1 }
    const { document } = parseHTML(renderToStaticMarkup(createElement(Bookshelf, {
      view: 'all', docs: [], filters: { format: 'all', sort: 'recent' }, syncingSites: new Set(),
      sites: [site, { ...site, id: 'unread', title: 'Reference', lastOpenedAt: null, readPages: 0 }]
    })))
    assert.deepEqual([...document.querySelectorAll('.book-card-format')].map(el => el.textContent.trim()), ['DocSite', 'DocSite'])
    assert.deepEqual([...document.querySelectorAll('.book-card-progress')].map(el => el.textContent), ['已阅读 25%', '已阅读 0%'])
    assert.equal(document.querySelector('.shelf-continue-meta').textContent, 'DocSite·已阅读 25%')
  } finally {
    await server.close()
  }
})

test('The bookshelf exposes an exit control when the app is fullscreen', async () => {
  const server = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { TopBar } = await server.ssrLoadModule('/src/renderer/src/components/TopBar.tsx')
    const renderBookshelfBar = (isFullscreen) => renderToStaticMarkup(createElement(TopBar, {
      doc: null,
      isFullscreen,
      isMaximized: false,
      pdfPage: 1,
      shelfSidebarExpanded: false
    }))
    assert.match(renderBookshelfBar(true), /<button[^>]*aria-label="退出全屏"/)
    assert.match(renderBookshelfBar(false), /<button[^>]*aria-label="最大化"/)
  } finally {
    await server.close()
  }
})

test('Generated resources/icon.png is transparent RGBA with zero corner background and icon.ico is valid', () => {
  const pngBuf = fs.readFileSync(path.resolve('resources/icon.png'))
  const icoStat = fs.statSync(path.resolve('resources/icon.ico'))
  assert.ok(pngBuf.length > 500)
  assert.ok(icoStat.size > 500)
  // PNG color type byte at IHDR offset 25 should be 6 (RGBA)
  assert.equal(pngBuf[25], 6)

  // Decompress IDAT to verify top-left corner pixel (0,0) has alpha === 0 (no background box)
  let offset = 8
  const idatChunks = []
  while (offset < pngBuf.length) {
    const len = pngBuf.readUInt32BE(offset)
    const type = pngBuf.subarray(offset + 4, offset + 8).toString('ascii')
    if (type === 'IDAT') {
      idatChunks.push(pngBuf.subarray(offset + 8, offset + 8 + len))
    }
    offset += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  // First byte is filter (0), bytes 1..4 are RGBA of (0,0)
  assert.equal(raw[4], 0, 'Corner pixel alpha must be 0 (transparent background)')
})

test('Shared 8 highlight colors, concise default AI prompts, search providers, and window IPC exist', () => {
  const colorsSrc = fs.readFileSync(path.resolve('src/shared/highlightColors.ts'), 'utf8')
  for (const id of ['amber', 'green', 'blue', 'rose', 'purple', 'teal', 'orange', 'gray']) {
    assert.ok(colorsSrc.includes(`id: '${id}'`), `Missing highlight color: ${id}`)
  }

  const promptsSrc = fs.readFileSync(path.resolve('src/shared/defaultPrompts.ts'), 'utf8')
  for (const key of ['translate:', 'explain:', 'vision:', 'ask:', 'outline:']) {
    assert.ok(promptsSrc.includes(key), `Missing default prompt key: ${key}`)
  }
  assert.ok(promptsSrc.includes('仅输出选中内容的译文'), 'Translate prompt should be concise and translation-only')

  const searchSrc = fs.readFileSync(path.resolve('src/main/search.ts'), 'utf8')
  assert.ok(searchSrc.includes("case 'baidu':"), 'Baidu search provider should be wired')
  assert.ok(searchSrc.includes("case 'custom-ai':"), 'Custom AI search provider should be wired')

  const ipcSrc = fs.readFileSync(path.resolve('src/main/ipc.ts'), 'utf8')
  for (const ch of [
    'capture:page-region',
    'window:minimize',
    'window:toggle-maximize',
    'window:close',
    'app:get-version'
  ]) {
    assert.ok(ipcSrc.includes(ch), `Missing IPC handler: ${ch}`)
  }

  const preloadSrc = fs.readFileSync(path.resolve('src/preload/index.ts'), 'utf8')
  assert.ok(preloadSrc.includes('getAppVersion'), 'Preload should expose getAppVersion')

  const settingsModalSrc = fs.readFileSync(
    path.resolve('src/renderer/src/components/SettingsModal.tsx'),
    'utf8'
  )
  assert.ok(
    settingsModalSrc.includes('getAppVersion') && settingsModalSrc.includes('settings-version'),
    'SettingsModal should fetch and render app version'
  )
})

test('First-tier enhancements (#3 theme accent/tint, #7 width/margins/PDF fit-width, #9 custom fonts) are wired cleanly', () => {
  const appearanceSrc = fs.readFileSync(path.resolve('src/shared/appearance.ts'), 'utf8')
  for (const sym of [
    'clampPaperWidth',
    'clampPaperMarginX',
    'resolveFontStack',
    'computeAccentTokens',
    'getPaperPalette',
    'PAPER_BG_PRESETS'
  ]) {
    assert.ok(appearanceSrc.includes(sym), `Missing appearance helper: ${sym}`)
  }

  const settingsMainSrc = fs.readFileSync(path.resolve('src/main/settings.ts'), 'utf8')
  for (const field of [
    'paperWidth',
    'paperMarginX',
    'pdfFitWidth',
    'readerFontFamily',
    'uiFontFamily',
    'accentColor',
    'paperBgPreset'
  ]) {
    assert.ok(settingsMainSrc.includes(field), `Missing persisted setting field: ${field}`)
  }

  const mainIndexSrc = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8')
  assert.ok(
    mainIndexSrc.includes('local-fonts') && mainIndexSrc.includes('getWindowBgColor'),
    'Main process should allow local-fonts permission and sync paperBgPreset window background'
  )

  const pdfSrc = fs.readFileSync(path.resolve('src/renderer/src/components/PdfReader.tsx'), 'utf8')
  assert.ok(
    pdfSrc.includes('ResizeObserver') && pdfSrc.includes('effectiveZoom'),
    'PdfReader should compute fitWidth zoom via ResizeObserver'
  )

  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  assert.ok(
    flowSrc.includes('paperWidth') && flowSrc.includes('scrollRatioRef'),
    'FlowReader should apply paperWidth and preserve scroll position on layout/font change'
  )
})


test('The bookshelf appearance drawer and reader settings share appearance controls', () => {
  const shelfControls = fs.readFileSync(path.resolve('src/renderer/src/components/BookshelfControls.tsx'), 'utf8')
  const readerSettings = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
  const shelfStyles = fs.readFileSync(path.resolve('src/renderer/src/styles/bookshelf.css'), 'utf8')
  assert.match(shelfControls, /<AppearanceControls\b/)
  assert.match(readerSettings, /<AppearanceControls\b/)
  assert.match(shelfStyles, /--shelf-accent:\s*var\(--accent\)/)
  assert.match(shelfStyles, /--shelf-canvas:\s*var\(--bg-app\)/)
})

test('Recent reading uses dedicated lastOpenedAt isolated from imports/metadata and note-jump avoids scrollIntoView', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-recent-'))
  const dbPath = path.join(root, 'library.db')
  let library
  try {
    library = new LibraryDatabase(dbPath, root)
    library.insertDocument({ id: 'a', title: 'Doc A', format: 'md', filePath: 'files/a.md', fileHash: 'ha' })
    library.insertDocument({ id: 'b', title: 'Doc B', format: 'pdf', filePath: 'files/b.pdf', fileHash: 'hb' })

    // Importing alone leaves lastOpenedAt null
    assert.equal(library.getDocument('a').lastOpenedAt, null)
    assert.equal(library.getDocument('b').lastOpenedAt, null)

    const tsA = library.markDocumentOpened('a')
    await new Promise((r) => setTimeout(r, 15))
    const tsB = library.markDocumentOpened('b')
    assert.ok(tsB > tsA)

    // Metadata updates / outline / favorite on Doc A must NOT alter lastOpenedAt
    library.updateOutline('a', '# Outline')
    library.setDocumentFavorite('a', true)
    assert.equal(library.getDocument('a').lastOpenedAt, tsA)
    assert.equal(library.getDocument('a').isFavorite, true)

    // Unopened doc C imported later stays unopened
    library.insertDocument({ id: 'c', title: 'Doc C', format: 'txt', filePath: 'files/c.txt', fileHash: 'hc' })
    assert.equal(library.getDocument('c').lastOpenedAt, null)
  } finally {
    library?.close()
    fs.rmSync(root, { recursive: true, force: true })
  }

  // Verify outer viewport lock and absence of scrollIntoView on reader/drawer targets
  const globalCss = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  assert.ok(globalCss.includes('overflow: clip;'), 'Outer shell should use overflow: clip')
  for (const rel of [
    'src/renderer/src/engine/anchorUtils.ts',
    'src/renderer/src/components/FlowReader.tsx',
    'src/renderer/src/components/PdfReader.tsx',
    'src/renderer/src/components/RightDrawer.tsx'
  ]) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8')
    assert.ok(!src.includes('.scrollIntoView('), `${rel} should not call scrollIntoView directly`)
  }

  const topBarSrc = fs.readFileSync(path.resolve('src/renderer/src/components/TopBar.tsx'), 'utf8')
  const leftDrawerSrc = fs.readFileSync(path.resolve('src/renderer/src/components/LeftDrawer.tsx'), 'utf8')
  assert.ok(topBarSrc.includes('onToggleFavorite'), 'TopBar should support favorite toggle in reader')
  assert.ok(leftDrawerSrc.includes("docScope === 'recent'") && leftDrawerSrc.includes("docScope === 'favorites'"))
})

test('Font picker uses custom unfiltered combobox, Ctrl+wheel zoom is wired, and notes support highlight/underline styles', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-note-style-'))
  const dbPath = path.join(root, 'library.db')
  let library
  try {
    // Legacy database without mark_style column
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, format TEXT NOT NULL, file_path TEXT,
        file_hash TEXT, outline_md TEXT, last_scroll_pos REAL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE notes (
        id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        anchor_json TEXT, quote_text TEXT, image_path TEXT,
        highlight_color TEXT DEFAULT 'amber', content_md TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT INTO documents VALUES ('d1', 'Doc', 'md', 'files/d1.md', 'h1', NULL, 0, 1, 1);
      INSERT INTO notes VALUES ('n-legacy', 'd1', NULL, 'quote', NULL, 'blue', 'legacy note', 1, 1);
    `)
    legacy.close()

    library = new LibraryDatabase(dbPath, root)
    const [legacyNote] = library.listNotes('d1')
    assert.equal(legacyNote.markStyle, 'highlight')

    const created = library.createNote({
      docId: 'd1',
      quoteText: 'hello',
      highlightColor: 'rose',
      markStyle: 'underline',
      contentMd: 'underlined note'
    })
    assert.equal(created.markStyle, 'underline')
    assert.equal(created.highlightColor, 'rose')

    const toggled = library.updateNote({ id: created.id, markStyle: 'highlight' })
    assert.equal(toggled.markStyle, 'highlight')
    assert.equal(toggled.highlightColor, 'rose')
    assert.equal(toggled.contentMd, 'underlined note')
  } finally {
    library?.close()
    fs.rmSync(root, { recursive: true, force: true })
  }

  const appearanceSrc = fs.readFileSync(path.resolve('src/renderer/src/components/AppearanceControls.tsx'), 'utf8')
  assert.ok(!appearanceSrc.includes('<datalist'), 'AppearanceControls must not use native filtered <datalist>')
  assert.ok(appearanceSrc.includes('font-dropdown') && appearanceSrc.includes('defaultMarkStyle'))

  const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
  assert.ok(appSrc.includes("addEventListener('wheel', onWheel, { passive: false })"))

  const paperCss = fs.readFileSync(path.resolve('src/renderer/src/styles/paper.css'), 'utf8')
  const pdfCss = fs.readFileSync(path.resolve('src/renderer/src/styles/pdf.css'), 'utf8')
  assert.ok(paperCss.includes('.style-underline') && pdfCss.includes('.style-underline'))
})

test('Bookshelf delete (#14), flow highlight persistence across scroll saves (#15), and multi-provider model config (#17)', async () => {
  // #14: Bookshelf card menu offers confirmed delete wired through App
  const bookshelfSrc = fs.readFileSync(path.resolve('src/renderer/src/components/Bookshelf.tsx'), 'utf8')
  assert.ok(
    bookshelfSrc.includes('onDelete') &&
      bookshelfSrc.includes('删除文档') &&
      bookshelfSrc.includes('确认删除') &&
      bookshelfSrc.includes('book-actions-danger'),
    'Bookshelf should expose two-step delete action in card more menu'
  )
  const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
  assert.match(appSrc, /<Bookshelf[\s\S]*onDelete=/, 'App should pass onDelete to Bookshelf')

  // #15: FlowReader HTML mount effect must not re-run on initialScrollPos / initialReadingPercent / saveScroll
  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  const innerHtmlMatch = /el\.innerHTML\s*=\s*html[\s\S]{0,1200}?\}, \[([^\]]*)\]/.exec(flowSrc)
  assert.ok(innerHtmlMatch, 'FlowReader innerHTML effect should exist')
  assert.ok(
    innerHtmlMatch[0].includes('applyFlowHighlights(el, notesRef.current)'),
    'FlowReader should synchronously re-apply highlights right after setting innerHTML'
  )
  assert.ok(
    !innerHtmlMatch[1].includes('initialScrollPos') &&
      !innerHtmlMatch[1].includes('initialReadingPercent') &&
      !innerHtmlMatch[1].includes('saveScroll'),
    `FlowReader innerHTML effect must not depend on scroll save props, got: [${innerHtmlMatch[1]}]`
  )

  // #17: Independent multi-provider storage & legacy migration
  const {
    buildInitialModelProviders,
    mergeModelProviderUpdates,
    resolveActiveProvider
  } = await importTypeScript('../src/shared/modelProviders.ts')

  const migratedKnown = buildInitialModelProviders({
    baseUrl: 'https://api.deepseek.com/v1/',
    model: 'deepseek-reasoner',
    fastModel: 'deepseek-chat',
    encryptedApiKey: 'b64:ds-secret',
    customModelPresets: [{ id: 'p1', label: 'Relay', baseUrl: 'https://relay.example/v1', model: 'm1', fastModel: 'm2' }]
  })
  assert.equal(migratedKnown.activeProviderId, 'deepseek')
  const dsMigrated = migratedKnown.modelProviders.find((p) => p.id === 'deepseek')
  assert.equal(dsMigrated.model, 'deepseek-reasoner')
  assert.equal(dsMigrated.encryptedApiKey, 'b64:ds-secret')
  assert.ok(migratedKnown.modelProviders.some((p) => p.id === 'p1' && !p.builtin))

  const migratedUnknown = buildInitialModelProviders({
    baseUrl: 'https://custom-gateway.internal/v1',
    model: 'my-model',
    fastModel: 'my-fast',
    encryptedApiKey: 'b64:gw-secret'
  })
  assert.equal(migratedUnknown.activeProviderId, 'custom-legacy')
  assert.equal(resolveActiveProvider(migratedUnknown.modelProviders, migratedUnknown.activeProviderId).encryptedApiKey, 'b64:gw-secret')

  const afterMultiSave = mergeModelProviderUpdates(
    migratedKnown.modelProviders,
    [
      { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', fastModel: 'gpt-4o-mini', apiKey: 'sk-openai-1', builtin: true },
      { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', fastModel: 'deepseek-chat', builtin: true },
      { id: 'custom-1', label: 'Proxy', baseUrl: 'https://proxy.test/v1', model: 'pm', fastModel: 'pf', apiKey: 'sk-proxy-1', builtin: false }
    ],
    (plain) => `enc:${plain}`
  )
  assert.equal(afterMultiSave.find((p) => p.id === 'openai').encryptedApiKey, 'enc:sk-openai-1')
  assert.equal(afterMultiSave.find((p) => p.id === 'deepseek').encryptedApiKey, 'b64:ds-secret')
  assert.equal(afterMultiSave.find((p) => p.id === 'custom-1').encryptedApiKey, 'enc:sk-proxy-1')

  const afterClearOpenAi = mergeModelProviderUpdates(
    afterMultiSave,
    [
      { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', fastModel: 'gpt-4o-mini', clearApiKey: true, builtin: true },
      { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', fastModel: 'deepseek-chat', builtin: true }
    ],
    (plain) => `enc:${plain}`
  )
  assert.equal(afterClearOpenAi.find((p) => p.id === 'openai').encryptedApiKey, undefined)
  assert.equal(afterClearOpenAi.find((p) => p.id === 'deepseek').encryptedApiKey, 'b64:ds-secret')

  const rightDrawerSrc = fs.readFileSync(path.resolve('src/renderer/src/components/RightDrawer.tsx'), 'utf8')
  const settingsModalSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
  const llmSrc = fs.readFileSync(path.resolve('src/main/llm.ts'), 'utf8')
  assert.ok(rightDrawerSrc.includes('value={activeProviderId}') && rightDrawerSrc.includes('onChange={onSwitchProvider}'))
  assert.ok(settingsModalSrc.includes('modelProviders') && settingsModalSrc.includes('activeProviderId'))
  assert.ok(llmSrc.includes('getRuntimeConfig(override?.providerId)'))
})

test('Linux packaging config, AppArmor/purge maintainer scripts, and cross-platform defaults are valid', () => {
  const builderYml = fs.readFileSync(path.resolve('electron-builder.yml'), 'utf8')
  for (const needle of [
    'linux:',
    'deb:',
    'StartupWMClass: moonbeam',
    'libgtk-3-0t64 | libgtk-3-0',
    'libasound2t64 | libasound2',
    'libgbm1',
    'scripts/linux/after-install.sh',
    'scripts/linux/after-remove.sh'
  ]) {
    assert.ok(builderYml.includes(needle), `Missing electron-builder Linux config: ${needle}`)
  }

  const allowedMacros = new Set(['executable', 'sanitizedProductName', 'productFilename'])
  for (const scriptRel of ['scripts/linux/after-install.sh', 'scripts/linux/after-remove.sh']) {
    const scriptSrc = fs.readFileSync(path.resolve(scriptRel), 'utf8')
    const macros = [...scriptSrc.matchAll(/\$\{([a-zA-Z]+)\}/g)].map((m) => m[1])
    for (const macro of macros) {
      assert.ok(
        allowedMacros.has(macro),
        `${scriptRel} contains unsupported electron-builder macro \${${macro}}`
      )
    }
  }

  const afterInstall = fs.readFileSync(path.resolve('scripts/linux/after-install.sh'), 'utf8')
  assert.ok(afterInstall.includes('apparmor_parser --skip-kernel-load'), 'after-install must probe AppArmor ABI support')
  assert.ok(!afterInstall.includes('@{exec_path}'), 'after-install must not reference undeclared @{exec_path}')
  assert.ok(!afterInstall.includes('--preprocess'), 'after-install should compile-check AppArmor profile without --preprocess')
  assert.ok(afterInstall.includes('apparmor_restrict_unprivileged_userns'), 'after-install must check userns sysctl')

  const afterRemove = fs.readFileSync(path.resolve('scripts/linux/after-remove.sh'), 'utf8')
  assert.ok(afterRemove.includes('"remove"') && afterRemove.includes('"purge"'), 'after-remove must handle remove and purge')
  assert.ok(afterRemove.includes('apparmor_parser -R'), 'after-remove must unload AppArmor profile')

  const mainIndex = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8')
  assert.ok(mainIndex.includes('fileURLToPath'), 'Main process should resolve file:// URIs from desktop %U args')

  const settingsSrc = fs.readFileSync(path.resolve('src/main/settings.ts'), 'utf8')
  assert.ok(
    settingsSrc.includes("process.platform === 'linux' ? 'quit' : 'tray'"),
    'Linux default closeBehavior should be quit'
  )
})

test('PDF horizontal pan (#22), /models fetch (#19), and active capture box (#18)', () => {
  // #22: PDF horizontal scroll & panning
  const pdfCss = fs.readFileSync(path.resolve('src/renderer/src/styles/pdf.css'), 'utf8')
  const pdfReaderSrc = fs.readFileSync(path.resolve('src/renderer/src/components/PdfReader.tsx'), 'utf8')
  assert.ok(pdfCss.includes('overflow-x: auto') && pdfCss.includes('width: max-content') && pdfCss.includes('.pdf-reader-stage.is-panning'))
  assert.ok(
    pdfReaderSrc.includes('isPanning') &&
      pdfReaderSrc.includes('spaceHeld') &&
      pdfReaderSrc.includes('scrollLeft'),
    'PdfReader should support space/middle-drag and Shift+wheel horizontal panning'
  )

  // #19: /models fetch IPC, gateway & unfiltered ModelComboInput
  const llmSrc = fs.readFileSync(path.resolve('src/main/llm.ts'), 'utf8')
  const ipcSrc = fs.readFileSync(path.resolve('src/main/ipc.ts'), 'utf8')
  const preloadSrc = fs.readFileSync(path.resolve('src/preload/index.ts'), 'utf8')
  const settingsModalSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
  assert.ok(llmSrc.includes('buildModelsUrl') && llmSrc.includes('async fetchModels'))
  assert.ok(ipcSrc.includes('settings:fetch-llm-models'))
  assert.ok(preloadSrc.includes('fetchLlmModels'))
  assert.ok(settingsModalSrc.includes('ModelComboInput') && settingsModalSrc.includes('fetchLlmModels'))
  assert.ok(!settingsModalSrc.includes('<datalist'), 'SettingsModal must not use native filtered <datalist>')

  // #18: Persistent active capture marquee across PDF & Flow readers
  const flowReaderSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
  assert.ok(pdfReaderSrc.includes('pdf-active-capture') && pdfReaderSrc.includes('activeCaptureRects'))
  assert.ok(flowReaderSrc.includes('flowCaptureBox') && flowReaderSrc.includes('flow-active-capture'))
  assert.ok(appSrc.includes('activeCapture={') && appSrc.includes('activeCaptureBox={'))
})

test('Resizable drawers (#24) and draggable/resizable floating right drawer (#23)', async () => {
  const {
    clampDrawerWidths,
    clampFloatingRect,
    resizeFloatingRect,
    DEFAULT_FLOATING_RECT,
    MIN_CENTER_READER_WIDTH,
    MIN_FLOATING_WIDTH,
    MIN_FLOATING_HEIGHT,
    MIN_LEFT_DRAWER_WIDTH,
    MIN_RIGHT_DRAWER_WIDTH
  } = await importTypeScript('../src/renderer/src/engine/workspaceLayout.ts')

  // #24: Clamping protects minimum center reader space and honors min/max bounds
  const wide = clampDrawerWidths({
    leftWidth: 420,
    rightWidth: 480,
    leftOpen: true,
    rightOpen: true,
    rightFloating: false,
    containerWidth: 1400
  })
  assert.equal(wide.leftWidth, 420)
  assert.equal(wide.rightWidth, 480)

  const tight = clampDrawerWidths({
    leftWidth: 500,
    rightWidth: 550,
    leftOpen: true,
    rightOpen: true,
    rightFloating: false,
    containerWidth: 960
  })
  assert.ok(960 - tight.leftWidth - tight.rightWidth >= MIN_CENTER_READER_WIDTH - 20)
  assert.ok(tight.leftWidth >= MIN_LEFT_DRAWER_WIDTH && tight.rightWidth >= MIN_RIGHT_DRAWER_WIDTH)

  // #23: Floating rect resolves right-aligned defaults, clamps on shrink, and preserves opposite edges on min resize
  const initialFloat = clampFloatingRect(DEFAULT_FLOATING_RECT, { width: 1200, height: 800 })
  assert.equal(initialFloat.x, 1200 - DEFAULT_FLOATING_RECT.width - 18)

  const shrunkFloat = clampFloatingRect({ x: 950, y: 650, width: 500, height: 600 }, { width: 700, height: 500 })
  assert.ok(shrunkFloat.x >= 8 && shrunkFloat.x + shrunkFloat.width <= 692)
  assert.ok(shrunkFloat.y >= 8 && shrunkFloat.y + shrunkFloat.height <= 492)

  const resizedSe = resizeFloatingRect(
    { x: 100, y: 80, width: 380, height: 420 },
    'se',
    40,
    60,
    { width: 1000, height: 800 }
  )
  assert.deepEqual(resizedSe, { x: 100, y: 80, width: 420, height: 480 })

  const resizedNwClamp = resizeFloatingRect(
    { x: 200, y: 150, width: 340, height: 350 },
    'nw',
    200,
    200,
    { width: 1000, height: 800 }
  )
  assert.equal(resizedNwClamp.width, MIN_FLOATING_WIDTH)
  assert.equal(resizedNwClamp.height, MIN_FLOATING_HEIGHT)
  assert.equal(resizedNwClamp.x + resizedNwClamp.width, 540)
  assert.equal(resizedNwClamp.y + resizedNwClamp.height, 500)

  const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
  const rightDrawerSrc = fs.readFileSync(path.resolve('src/renderer/src/components/RightDrawer.tsx'), 'utf8')
  const globalCss = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  assert.ok(
    appSrc.includes('drawer-resizer') &&
      appSrc.includes('ResizeObserver') &&
      appSrc.includes('isFloating={') &&
      appSrc.includes('onToggleFloating={') &&
      appSrc.includes('onResetFloating={')
  )
  assert.ok(
    rightDrawerSrc.includes('is-floating') &&
      rightDrawerSrc.includes('floating-resize-handle') &&
      !rightDrawerSrc.includes('.scrollIntoView(')
  )
  assert.ok(globalCss.includes('.drawer-resizer') && globalCss.includes('.drawer-right.is-floating'))
})

test('Viewport virtualization for large flow documents (#25)', async () => {
  const {
    buildHeightMetrics,
    computeVisibleRange,
    estimateSectionHeight,
    findSectionForBlockIndex,
    findSectionForHeadingId
  } = await importTypeScript('../src/renderer/src/engine/flowVirtualizer.ts')

  // Build 500 synthetic sections (~5,000 blocks)
  const sections = Array.from({ length: 500 }, (_, i) => ({
    index: i,
    html: `<p data-block-index="${i * 10}">Section ${i}</p>`,
    minBlockIndex: i * 10,
    maxBlockIndex: i * 10 + 9,
    headingIds: i % 10 === 0 ? [`h-${i}`] : [],
    charCount: 1600,
    elementCount: 8,
    hasHeavyBlock: i % 25 === 0
  }))

  const measured = new Map([[12, 420]])
  const metrics = buildHeightMetrics(sections, measured, { fontSize: 16, contentWidth: 660 })
  assert.equal(metrics.heights[12], 420)
  assert.ok(metrics.totalHeight > 50000)

  const midScroll = Math.round(metrics.totalHeight * 0.5)
  const range = computeVisibleRange({
    offsets: metrics.offsets,
    heights: metrics.heights,
    totalHeight: metrics.totalHeight,
    scrollTop: midScroll,
    viewportHeight: 800
  })

  const mountedCount = range.endIndex - range.startIndex + 1
  assert.ok(mountedCount > 0 && mountedCount < 25, `Expected small mounted window, got ${mountedCount}`)
  assert.ok(range.topSpacerHeight > 0 && range.bottomSpacerHeight > 0)
  let mountedHeightSum = 0
  for (let i = range.startIndex; i <= range.endIndex; i++) mountedHeightSum += metrics.heights[i]
  assert.equal(range.topSpacerHeight + mountedHeightSum + range.bottomSpacerHeight, metrics.totalHeight)

  // Pinned section index guarantees jump target mounts even outside overscan
  const pinnedRange = computeVisibleRange({
    offsets: metrics.offsets,
    heights: metrics.heights,
    totalHeight: metrics.totalHeight,
    scrollTop: 0,
    viewportHeight: 800,
    pinnedSectionIndex: 420
  })
  assert.ok(pinnedRange.startIndex <= 420 && pinnedRange.endIndex >= 420)

  assert.equal(findSectionForBlockIndex(sections, 255), 25)
  assert.equal(findSectionForHeadingId(sections, 'h-300'), 300)

  const smallH = estimateSectionHeight(sections[0], { fontSize: 14, contentWidth: 660 })
  const largeH = estimateSectionHeight(sections[0], { fontSize: 22, contentWidth: 660 })
  assert.ok(largeH > smallH)

  const parserSrc = fs.readFileSync(path.resolve('src/renderer/src/engine/docParser.ts'), 'utf8')
  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  const paperCss = fs.readFileSync(path.resolve('src/renderer/src/styles/paper.css'), 'utf8')
  assert.ok(parserSrc.includes('FlowVirtualSection') && parserSrc.includes('sections,'))
  assert.ok(
    flowSrc.includes('VirtualSectionView') &&
      flowSrc.includes('computeVisibleRange') &&
      flowSrc.includes('flow-vspacer') &&
      flowSrc.includes('findSectionForBlockIndex') &&
      flowSrc.includes('findSectionForHeadingId') &&
      !flowSrc.includes('.scrollIntoView(')
  )
  assert.ok(paperCss.includes('.flow-vspacer') && paperCss.includes('.flow-vsection'))
})

test('Reading clock pauses in the background, after five minutes idle, and during suspension', async () => {
  const { ReadingClock } = await importTypeScript('../src/renderer/src/engine/readingClock.ts')
  const clock = new ReadingClock(0)
  assert.equal(clock.tick(10_000), null)
  assert.equal(clock.setForeground(true, 10_000), null)
  assert.deepEqual(clock.tick(20_000), { start: 10_000, end: 20_000 })
  assert.deepEqual(clock.setForeground(false, 22_000), { start: 20_000, end: 22_000 })
  assert.equal(clock.tick(30_000), null)
  clock.activity(31_000)
  assert.equal(clock.tick(35_000), null)
  clock.setForeground(true, 40_000)
  for (let time = 50_000; time <= 335_000; time += 10_000) clock.tick(time)
  assert.deepEqual(clock.tick(345_000), { start: 330_000, end: 340_000 })
  assert.equal(clock.tick(350_000), null)
  clock.activity(352_000)
  assert.deepEqual(clock.tick(360_000), { start: 352_000, end: 360_000 })
  assert.equal(clock.tick(420_000), null)
  assert.equal(clock.tick(430_000), null)
  clock.activity(431_000)
  assert.deepEqual(clock.tick(440_000), { start: 431_000, end: 440_000 })
})

test('Reading history totals local days across midnight, survives reopen, and follows document deletion', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-reading-'))
  const dbPath = path.join(root, 'library.db')
  let library = new LibraryDatabase(dbPath, root)
  try {
    library.insertDocument({ id: 'doc', title: 'Paper', format: 'md', filePath: 'paper.md', fileHash: 'hash' })
    library.markDocumentOpened('doc')
    assert.deepEqual(library.listReadingDays('2026-08'), [])
    const midnight = new Date(2026, 8, 1).getTime()
    library.recordReadingInterval('doc', midnight - 2500, midnight + 7500)
    library.recordReadingInterval('doc', midnight + 7500, midnight + 12500)
    library.recordReadingInterval('missing', midnight, midnight + 2000)
    library.recordReadingInterval('doc', midnight, midnight + 60_000)
    library.recordReadingInterval('doc', midnight, midnight - 100)
    library.close()
    library = new LibraryDatabase(dbPath, root)
    assert.deepEqual(library.listReadingDays('2026-08'), [
      { day: '2026-08-31', docId: 'doc', title: 'Paper', durationMs: 2500 }
    ])
    assert.deepEqual(library.listReadingDays('2026-09'), [
      { day: '2026-09-01', docId: 'doc', title: 'Paper', durationMs: 12500 }
    ])
    assert.deepEqual(library.listReadingDays('2026-10'), [])
    library.deleteDocument('doc')
    assert.deepEqual(library.listReadingDays('2026-09'), [])
  } finally {
    library.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Reader outline nests headings under the nearest shallower heading and preserves order', async () => {
  const { buildOutlineTree } = await importTypeScript('../src/renderer/src/engine/outlineTree.ts')
  const toc = [
    { id: 'a', title: 'First', level: 2 },
    { id: 'b', title: 'Deep', level: 4, pageNumber: 3 },
    { id: 'c', title: 'Middle', level: 3 },
    { id: 'd', title: 'Next', level: 2 },
    { id: 'e', title: 'New root', level: 1 }
  ]
  const tree = buildOutlineTree(toc)
  assert.deepEqual(tree.map((node) => node.item.id), ['a', 'd', 'e'])
  assert.deepEqual(tree[0].children.map((node) => node.item.id), ['b', 'c'])
  assert.equal(tree[0].children[0].item.pageNumber, 3)
  assert.deepEqual(buildOutlineTree([]), [])
})

test('Reader dock dragging reserves room for both panels and keeps the chosen split across window sizes', async () => {
  const { getReaderDockSizes, getDefaultWorkspaceLayout, loadWorkspaceLayout, saveWorkspaceLayout } =
    await importTypeScript('../src/renderer/src/engine/workspaceLayout.ts')
  assert.deepEqual(getReaderDockSizes(0, null), { min: 0, max: 0, height: 0 })
  assert.deepEqual(getReaderDockSizes(700, null), { min: 136, max: 544, height: 320 })
  assert.equal(getReaderDockSizes(700, 0.6).height, 420)
  assert.equal(getReaderDockSizes(500, 0.6).height, 300)
  assert.equal(getReaderDockSizes(700, 0).height, 136)
  assert.equal(getReaderDockSizes(700, 1).height, 544)
  assert.deepEqual(getReaderDockSizes(270, 1), { min: 108, max: 122, height: 122 })

  const data = new Map()
  const oldWindow = globalThis.window
  globalThis.window = { localStorage: { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) } }
  try {
    const defaults = getDefaultWorkspaceLayout()
    assert.equal(defaults.readerDockShare, null)
    saveWorkspaceLayout({ ...defaults, rightWidth: 395, readerDockShare: 0.6 })
    assert.equal(loadWorkspaceLayout().readerDockShare, 0.6)
    assert.equal(loadWorkspaceLayout().rightWidth, 395)
    saveWorkspaceLayout({ ...defaults, readerDockShare: 2 })
    assert.equal(loadWorkspaceLayout().readerDockShare, null)
    const { readerDockShare, ...legacyLayout } = defaults
    saveWorkspaceLayout(legacyLayout)
    assert.equal(loadWorkspaceLayout().readerDockShare, null)
  } finally {
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})

function assertTransparentRgbaPng(filePath) {
  const buf = fs.readFileSync(path.resolve(filePath))
  assert.ok(buf.length > 100, `${filePath} should not be empty`)
  assert.equal(buf[25], 6, `${filePath} must be RGBA (color type 6)`)
  let offset = 8
  const idatChunks = []
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    if (type === 'IDAT') {
      idatChunks.push(buf.subarray(offset + 8, offset + 8 + len))
    }
    offset += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  assert.equal(raw[4], 0, `${filePath} corner pixel alpha must be 0`)
}

test('macOS port preserves its assets, entitlements, and both architecture builds', () => {
  const icnsPath = path.resolve('resources/icon.icns')
  const icnsBuf = fs.readFileSync(icnsPath)
  assert.ok(icnsBuf.length > 10 * 1024, 'resources/icon.icns should be > 10 KB')
  assert.equal(icnsBuf.subarray(0, 4).toString('ascii'), 'icns', 'resources/icon.icns must have icns magic header')

  assertTransparentRgbaPng('resources/trayTemplate.png')
  assertTransparentRgbaPng('resources/trayTemplate@2x.png')

  const entitlements = fs.readFileSync(path.resolve('build/entitlements.mac.plist'), 'utf8')
  for (const key of [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation',
    'com.apple.security.network.client',
    'com.apple.security.files.user-selected.read-write'
  ]) {
    assert.ok(entitlements.includes(key), `Missing macOS entitlement key: ${key}`)
  }

  const builderYml = fs.readFileSync(path.resolve('electron-builder.yml'), 'utf8')
  for (const token of ['mac:', 'dmg:', 'icon.icns', 'trayTemplate*.png', 'entitlements.mac.plist', '${arch}']) {
    assert.ok(builderYml.includes(token), `electron-builder.yml missing macOS token: ${token}`)
  }

  const macConfig = builderYml.match(/^mac:\r?\n((?: +.*\r?\n)+)/m)?.[1] ?? ''
  assert.match(
    macConfig,
    /^  target:\r?\n    - dmg\r?\n    - zip\r?\n?$/m,
    'macOS targets should use the architecture selected by the CLI'
  )

  const pkgJson = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'))
  assert.ok(
    pkgJson.scripts?.['build:mac:apple']?.includes('--arm64') &&
      pkgJson.scripts?.['build:mac:intel']?.includes('--x64'),
    'package.json should provide Apple Silicon and Intel build scripts'
  )

  const mainIndexSrc = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8')
  for (const token of [
    'hiddenInset',
    'trafficLightPosition',
    'setupApplicationMenu',
    'open-file',
    'setTemplateImage'
  ]) {
    assert.ok(mainIndexSrc.includes(token), `src/main/index.ts missing macOS token: ${token}`)
  }

  const preloadSrc = fs.readFileSync(path.resolve('src/preload/index.ts'), 'utf8')
  assert.ok(
    preloadSrc.includes('platform: process.platform') && preloadSrc.includes('onOpenSettings'),
    'src/preload/index.ts should expose platform and onOpenSettings'
  )

  const settingsMainSrc = fs.readFileSync(path.resolve('src/main/settings.ts'), 'utf8')
  assert.ok(
    settingsMainSrc.includes("'safe:'") && settingsMainSrc.includes("'dpapi:'"),
    'src/main/settings.ts should support both safe: and dpapi: secret prefixes'
  )

  const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
  const topBarSrc = fs.readFileSync(path.resolve('src/renderer/src/components/TopBar.tsx'), 'utf8')
  const bookshelfControlsSrc = fs.readFileSync(
    path.resolve('src/renderer/src/components/BookshelfControls.tsx'),
    'utf8'
  )
  const settingsModalSrc = fs.readFileSync(
    path.resolve('src/renderer/src/components/SettingsModal.tsx'),
    'utf8'
  )
  const globalCss = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  const bookshelfCss = fs.readFileSync(path.resolve('src/renderer/src/styles/bookshelf.css'), 'utf8')

  assert.ok(appSrc.includes('is-mac') && appSrc.includes("platform === 'darwin'"))
  assert.ok(topBarSrc.includes('!isMac') && topBarSrc.includes("platform === 'darwin'"))
  assert.ok(bookshelfControlsSrc.includes("platform === 'darwin'"))
  assert.ok(settingsModalSrc.includes("platform === 'darwin'"))
  assert.ok(globalCss.includes('.app-shell.is-mac:not(.is-fullscreen) .topbar'))
  assert.ok(bookshelfCss.includes('.app-shell.is-mac.is-bookshelf:not(.is-fullscreen) .topbar'))
})

test('CI names daily packages with the commit hash and release packages with the version', async () => {
  const { packageNames } = await import('../scripts/ci-packages.mjs')
  const sha = '0123456789abcdef0123456789abcdef01234567'
  assert.deepEqual(packageNames('windows-x64', '1.2.3', sha), [
    'MoonBeam-1.2.3-windows-x64-0123456789ab.exe'
  ])
  assert.deepEqual(packageNames('macos-arm64', '1.2.3', sha), [
    'MoonBeam-1.2.3-macos-arm64-0123456789ab.dmg',
    'MoonBeam-1.2.3-macos-arm64-0123456789ab.zip'
  ])
  assert.deepEqual(packageNames('macos-x64', '1.2.3'), [
    'MoonBeam-1.2.3-macos-x64.dmg',
    'MoonBeam-1.2.3-macos-x64.zip'
  ])
  assert.deepEqual(packageNames('linux-amd64', '1.2.3'), ['MoonBeam-1.2.3-linux-amd64.deb'])
  assert.throws(() => packageNames('linux-arm64', '1.2.3'), /Unknown package target/)
})

test('Release validation rejects a mismatched tag and missing or unexpected installers', async () => {
  const { packageNames, verifyReleasePackages } = await import('../scripts/ci-packages.mjs')
  const version = '1.2.3'
  const names = ['windows-x64', 'macos-arm64', 'macos-x64', 'linux-amd64']
    .flatMap((target) => packageNames(target, version))
  assert.doesNotThrow(() => verifyReleasePackages(names, version, 'v1.2.3'))
  assert.throws(() => verifyReleasePackages(names, version, 'v1.2.4'), /package\.json version/)
  assert.throws(() => verifyReleasePackages(names.slice(1), version, 'v1.2.3'), /Missing:/)
  assert.throws(() => verifyReleasePackages([...names, 'debug.log'], version, 'v1.2.3'), /Unexpected:/)
})

test('Release retries reject extra, empty, or incompletely uploaded remote assets', async () => {
  const { packageNames, verifyReleaseInventory } = await import('../scripts/ci-packages.mjs')
  const version = '1.2.3'
  const tag = 'v1.2.3'
  const assets = ['windows-x64', 'macos-arm64', 'macos-x64', 'linux-amd64']
    .flatMap((target) => packageNames(target, version))
    .map((name) => ({ name, size: 123, state: 'uploaded' }))
  assert.doesNotThrow(() => verifyReleaseInventory(assets, version, tag))
  assert.doesNotThrow(() => verifyReleaseInventory(assets.slice(1), version, tag, { draft: true }))
  assert.throws(() => verifyReleaseInventory(assets.slice(1), version, tag), /Missing:/)
  assert.throws(
    () => verifyReleaseInventory([...assets, { name: 'extra.txt' }], version, tag, { draft: true }),
    /Unexpected: extra\.txt/
  )
  assert.throws(
    () => verifyReleaseInventory([{ ...assets[0], size: 0 }, ...assets.slice(1)], version, tag),
    /Missing or incomplete upload/
  )
  assert.throws(
    () => verifyReleaseInventory([{ ...assets[0], state: 'starter' }, ...assets.slice(1)], version, tag),
    /Missing or incomplete upload/
  )
})

test('Markdown local image bundling (#27), strict asset path checks, and orphan capture cleanup (#38)', async () => {
  const {
    bundleMarkdownLocalImages,
    isAllowedMoonbeamAssetPath,
    isPathInsideDir
  } = await importTypeScript('../src/main/markdownAssets.ts')
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-md-assets-'))
  let library
  try {
    const srcDir = path.join(root, 'source')
    const dataRoot = path.join(root, 'data')
    const filesDir = path.join(dataRoot, 'files')
    const capturesDir = path.join(dataRoot, 'captures')
    fs.mkdirSync(path.join(srcDir, 'assets'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, 'images'), { recursive: true })
    fs.mkdirSync(filesDir, { recursive: true })
    fs.mkdirSync(capturesDir, { recursive: true })

    fs.writeFileSync(path.join(srcDir, 'assets', 'demo.png'), Buffer.from('png-demo'))
    fs.writeFileSync(path.join(srcDir, 'images', '中文 图.jpg'), Buffer.from('jpg-cn'))
    fs.writeFileSync(path.join(srcDir, 'images', 'wiki.png'), Buffer.from('png-wiki'))

    const mdFile = path.join(srcDir, 'note.md')
    const rawMd = [
      '![demo](./assets/demo.png)',
      '![cn](./images/%E4%B8%AD%E6%96%87%20%E5%9B%BE.jpg)',
      '![[wiki.png|320]]',
      '<img src="./assets/demo.png" width="200">',
      '![remote](https://example.com/a.png)',
      '[refimg]: ./assets/demo.png',
      '```md',
      '![code-example](./assets/demo.png)',
      '```'
    ].join('\n')

    const bundled = bundleMarkdownLocalImages({
      markdown: rawMd,
      sourceFilePath: mdFile,
      docId: 'doc-md-1',
      filesDir
    })
    assert.equal(bundled.copiedCount, 3)
    const demoMatch = /!\[demo\]\((moonbeam-asset:\/\/files\/doc-md-1-assets\/img-\d{3}-[0-9a-f]+\.png)\)/.exec(
      bundled.markdown
    )
    assert.ok(demoMatch, 'Relative markdown image should be rewritten to moonbeam-asset://')
    const demoUrl = demoMatch[1]
    assert.match(bundled.markdown, /!\[cn\]\(moonbeam-asset:\/\/files\/doc-md-1-assets\/img-\d{3}-[0-9a-f]+\.jpg\)/)
    assert.match(
      bundled.markdown,
      /<img src="moonbeam-asset:\/\/files\/doc-md-1-assets\/img-\d{3}-[0-9a-f]+\.png" width="320" alt="" \/>/
    )
    assert.ok(bundled.markdown.includes(`<img src="${demoUrl}" width="200">`), 'Duplicate HTML img should share archived asset')
    assert.ok(bundled.markdown.includes(`[refimg]: ${demoUrl}`), 'Reference definition should share archived asset')
    assert.ok(bundled.markdown.includes('![remote](https://example.com/a.png)'))
    assert.ok(bundled.markdown.includes('![code-example](./assets/demo.png)'), 'Code blocks must not be rewritten')
    assert.equal(fs.readdirSync(path.join(filesDir, 'doc-md-1-assets')).length, 3)

    // Strict directory boundary checks (#38)
    assert.equal(isPathInsideDir(path.join(capturesDir, 'ok.png'), capturesDir), true)
    assert.equal(isPathInsideDir(path.join(dataRoot, 'captures_evil', 'bad.png'), capturesDir), false)
    assert.equal(isAllowedMoonbeamAssetPath(path.join(capturesDir, 'ok.png'), capturesDir, filesDir), true)
    assert.equal(
      isAllowedMoonbeamAssetPath(path.join(filesDir, 'doc-md-1-assets', 'img-001.png'), capturesDir, filesDir),
      true
    )
    assert.equal(isAllowedMoonbeamAssetPath(path.join(filesDir, 'doc-md-1.md'), capturesDir, filesDir), false)
    assert.equal(
      isAllowedMoonbeamAssetPath(path.join(dataRoot, 'captures_evil', 'bad.png'), capturesDir, filesDir),
      false
    )

    // Orphan capture cleanup & doc-assets deletion on deleteNote / deleteChatSession / deleteDocument
    library = new LibraryDatabase(path.join(dataRoot, 'library.db'), dataRoot)
    const archivedMd = path.join(filesDir, 'doc-md-1.md')
    fs.writeFileSync(archivedMd, bundled.markdown, 'utf8')
    library.insertDocument({
      id: 'doc-md-1',
      title: 'Note',
      format: 'md',
      filePath: path.join('files', 'doc-md-1.md'),
      fileHash: 'hash-md-1'
    })

    const sharedCap = path.join(capturesDir, 'shared.png')
    const noteOnlyCap = path.join(capturesDir, 'note-only.png')
    const orphanCap = path.join(capturesDir, 'orphan.png')
    fs.writeFileSync(sharedCap, 'x')
    fs.writeFileSync(noteOnlyCap, 'y')
    fs.writeFileSync(orphanCap, 'z')

    const noteA = library.createNote({ docId: 'doc-md-1', imagePath: 'captures/note-only.png', contentMd: 'n1' })
    const noteB = library.createNote({ docId: 'doc-md-1', imagePath: 'captures/shared.png', contentMd: 'n2' })
    const session = library.createChatSession('doc-md-1')
    library.addChatMessage({ sessionId: session.id, role: 'user', content: 'q', imagePath: 'captures/shared.png' })

    assert.equal(library.cleanupOrphanCaptures(0), 1)
    assert.equal(fs.existsSync(orphanCap), false)
    assert.equal(fs.existsSync(noteOnlyCap), true)
    assert.equal(fs.existsSync(sharedCap), true)

    library.deleteNote(noteA.id)
    assert.equal(fs.existsSync(noteOnlyCap), false)

    library.deleteNote(noteB.id)
    assert.equal(fs.existsSync(sharedCap), true, 'Shared capture still referenced by chat must remain')

    library.deleteChatSession(session.id)
    assert.equal(fs.existsSync(sharedCap), false, 'Capture unreferenced after deleting chat session must be removed')

    library.deleteDocument('doc-md-1')
    assert.equal(fs.existsSync(path.join(filesDir, 'doc-md-1-assets')), false, 'Bundled md assets dir must be cleaned up')
  } finally {
    library?.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Tutor keeps a stable document prefix and budgets long documents and conversations', async () => {
  const { buildTutorContext, estimateMessageTokens } = await importTypeScript('../src/main/tutorContext.ts')
  const chunks = Array.from({ length: 50 }, (_, chunkIndex) => ({
    chunkIndex, pageNumber: chunkIndex + 1, headingPath: `Chapter ${Math.floor(chunkIndex / 5) + 1}`,
    content: `Evidence ${chunkIndex} ` + '内容'.repeat(420)
  }))
  const history = Array.from({ length: 22 }, (_, i) => ({
    id: `${i}`, role: i % 2 ? 'assistant' : 'user', content: `Turn ${i} ` + 'word '.repeat(85), quoteText: null
  }))
  const common = {
    title: 'Long paper', instruction: 'Read carefully', chunks, history, includeFullText: true,
    inputBudget: 6200, checkpoint: { summary: '', throughId: null }
  }
  const first = buildTutorContext({ ...common, question: 'Compare results', currentPage: 1, retrieve: () => [chunks[10]] })
  const second = buildTutorContext({ ...common, question: 'Explain evidence', currentPage: 32, retrieve: () => [chunks[33]] })
  assert.equal(first.mode, 'retrieval')
  assert.equal(first.messages[0].content, second.messages[0].content)
  assert.notEqual(first.messages.at(-1).content, second.messages.at(-1).content)
  assert.ok(first.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0) <= common.inputBudget)
  assert.ok(first.checkpoint.throughId)
  assert.ok(first.evidence.some((item) => item.pageNumber === 11))
  assert.ok(second.evidence.some((item) => item.pageNumber === 34))
  const resumed = buildTutorContext({ ...common, checkpoint: first.checkpoint, question: 'Continue', retrieve: () => [] })
  assert.deepEqual(resumed.checkpoint, first.checkpoint)
  const short = buildTutorContext({ ...common, chunks: chunks.slice(0, 1), history: [], question: 'Why?', retrieve: () => [] })
  assert.equal(short.mode, 'full')
  assert.ok(short.messages[0].content.includes(chunks[0].content))
  const broad = buildTutorContext({ ...common, history: [], question: '概括全文', retrieve: () => [] })
  assert.ok(broad.evidence.some((item) => item.pageNumber >= 40))
  const noRecall = buildTutorContext({ ...common, history: [], question: 'Zebras?', currentPage: 31, retrieve: () => [] })
  assert.ok(noRecall.evidence.some((item) => item.pageNumber === 31))
})

test('Legacy tutor messages migrate once and independent sessions resume after reopening SQLite', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const legacy = new DatabaseSync(':memory:')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-tutor-'))
  const dbPath = path.join(root, 'library.db')
  let library
  try {
    legacy.exec(`ATTACH DATABASE '${dbPath.replaceAll("'", "''")}' AS fixture;
      CREATE TABLE fixture.documents (id TEXT PRIMARY KEY, title TEXT NOT NULL, format TEXT NOT NULL,
        file_path TEXT, file_hash TEXT NOT NULL, outline_md TEXT, last_scroll_pos REAL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO fixture.documents VALUES ('doc', 'Legacy', 'pdf', 'files/doc.pdf', 'revision', NULL, 0, 1, 1);
      CREATE TABLE fixture.chat_messages (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        role TEXT NOT NULL, content TEXT NOT NULL, quote_text TEXT, image_path TEXT, sources_json TEXT, created_at INTEGER NOT NULL);
      INSERT INTO fixture.chat_messages VALUES ('legacy', 'doc', 'user', 'Original question', NULL, NULL, NULL, 2);`)
    legacy.exec('DETACH DATABASE fixture')
    library = new LibraryDatabase(dbPath, root)
    const [imported] = library.listChatSessions('doc')
    assert.equal(imported.documentVersion, 'revision')
    assert.equal(library.listChatMessages(imported.id)[0].id, 'legacy')
    const fresh = library.createChatSession('doc')
    assert.deepEqual(library.listChatMessages(fresh.id), [])
    const question = library.addChatMessage({ sessionId: fresh.id, role: 'user', content: 'New question' })
    const answer = library.addChatMessage({ sessionId: fresh.id, role: 'assistant', content: 'New answer' })
    assert.equal(question.docId, 'doc')
    library.saveChatCheckpoint(fresh.id, { summary: 'Prior discussion', throughId: answer.id })
    library.setChatSessionArchived(imported.id, true)
    library.close()
    library = new LibraryDatabase(dbPath, root)
    assert.equal(library.listChatSessions('doc').length, 2)
    assert.ok(library.getChatSession(imported.id).archivedAt)
    assert.equal(library.getChatSession(fresh.id).checkpoint.summary, 'Prior discussion')
    assert.equal(library.listChatMessages(fresh.id).length, 2)
    assert.throws(() => library.addChatMessage({ sessionId: imported.id, role: 'user', content: 'Archived' }), /归档/)
    library.setChatSessionArchived(imported.id, false)
    library.deleteChatSession(imported.id)
    assert.deepEqual(library.listChatMessages(imported.id), [])
    assert.equal(library.listChatMessages(fresh.id).length, 2)
  } finally {
    legacy.close()
    library?.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Markdown rendering sanitizes unsafe HTML/CSS (#34), protects display math $ sequences, and matches full-text budget (#38)', async () => {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { renderMarkdownWithMath } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')
    const { buildTutorContext, estimateTextTokens } = await server.ssrLoadModule('/src/main/tutorContext.ts')

    const dirty = [
      '<style>body { background: red !important; }</style>',
      '<script>window.pwned = 1</script>',
      '<img src="x" onerror="alert(1)" />',
      '<a href="javascript:alert(1)">bad</a>',
      '<a href="https://example.com/docs">good</a>',
      '<img src="moonbeam-asset://files/d1-assets/a.png" />',
      '<img src="data:image/svg+xml;base64,PHN2Zz4=" />',
      '',
      '$$',
      "\\text{Cost} = \\$' + \\$&",
      '$$'
    ].join('\n')

    const rendered = renderMarkdownWithMath(dirty)
    assert.ok(!/<style\b/i.test(rendered), '<style> must be stripped')
    assert.ok(!/<script\b/i.test(rendered), '<script> must be stripped')
    assert.ok(!/\bonerror\s*=/i.test(rendered), 'Event handlers must be stripped')
    assert.ok(!/javascript:/i.test(rendered), 'javascript: URLs must be stripped')
    assert.ok(!/data:image\/svg\+xml/i.test(rendered), 'SVG data URLs must be stripped')
    assert.ok(rendered.includes('https://example.com/docs'), 'Safe https links must remain')
    assert.ok(rendered.includes('moonbeam-asset://files/d1-assets/a.png'), 'Local asset images must remain')
    assert.ok(rendered.includes('bandu-math-block') && rendered.includes('katex'), 'Display math must render cleanly')
    assert.equal(
      (rendered.match(/https:\/\/example\.com\/docs/g) ?? []).length,
      1,
      'Display math with $\x27 / $& must not duplicate surrounding HTML via String.replace'
    )

    const boundaryChunks = [
      { id: 'c1', docId: 'd1', chunkIndex: 0, pageNumber: null, headingPath: '第一章 概述', content: 'A'.repeat(120) },
      { id: 'c2', docId: 'd1', chunkIndex: 1, pageNumber: null, headingPath: '第二章 方法', content: 'B'.repeat(120) }
    ]
    const chunkTokens = boundaryChunks.reduce((sum, c) => sum + estimateTextTokens(c.content) + 20, 0)
    const ctx = buildTutorContext({
      title: 'Boundary',
      instruction: 'Read carefully',
      chunks: boundaryChunks,
      history: [],
      includeFullText: true,
      inputBudget: Math.max(1200, chunkTokens * 3),
      checkpoint: { summary: '', throughId: null },
      question: 'Overview?',
      retrieve: () => []
    })
    assert.equal(ctx.mode, 'full')
  } finally {
    await server.close()
  }
})

test('Virtualization (#29-#31, #35), streaming races (#36), PDF lifecycle (#37), and cross-block anchors (#38) are wired cleanly', async () => {
  const { findSectionForBlockIndex } = await importTypeScript('../src/renderer/src/engine/flowVirtualizer.ts')
  const sectionsWithGap = [
    { index: 0, html: '<p>0</p>', minBlockIndex: 0, maxBlockIndex: 4, headingIds: [], charCount: 100, elementCount: 5, hasHeavyBlock: false },
    { index: 1, html: '<hr>', minBlockIndex: -1, maxBlockIndex: -1, headingIds: [], charCount: 0, elementCount: 1, hasHeavyBlock: false },
    { index: 2, html: '<p>5</p>', minBlockIndex: 5, maxBlockIndex: 9, headingIds: [], charCount: 100, elementCount: 5, hasHeavyBlock: false }
  ]
  assert.equal(findSectionForBlockIndex(sectionsWithGap, 7), 2)
  assert.equal(findSectionForBlockIndex(sectionsWithGap, 2), 0)

  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  assert.ok(flowSrc.includes('pendingScrollTopRef'), '#29 deferred virtualized scroll restore')
  assert.ok(flowSrc.includes('jumpSeq') && flowSrc.includes('[isVirtualized, visibleRange, jumpSeq]'), '#30 jump effect triggers even within mounted range')
  assert.ok(flowSrc.includes('EMPTY_NOTES') && flowSrc.includes('writtenHtmlRef'), '#31 stable memoized section notes')
  assert.ok(!flowSrc.includes('stage.scrollTop += delta'), '#35 section measure scroll anchoring must use instant scrollTo')
  assert.ok(flowSrc.includes('marqueeCleanupRef'), '#38 window-level marquee cleanup')

  const globalCss = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  const readerStageBlock = /\.reader-stage\s*\{[^}]*\}/.exec(globalCss)?.[0] ?? ''
  assert.ok(!readerStageBlock.includes('scroll-behavior: smooth'), '#35 .reader-stage must not force global smooth scrolling')

  const pdfSrc = fs.readFileSync(path.resolve('src/renderer/src/components/PdfReader.tsx'), 'utf8')
  assert.ok(pdfSrc.includes('setIsVisible(entry.isIntersecting)') && pdfSrc.includes('canvas.width = 0'), '#37 off-screen PDF page canvas release')
  assert.ok(
    pdfSrc.includes('getPdfIndexNextPage(docId)') && pdfSrc.includes('appendPdfIndexBatch') && pdfSrc.includes('onParsed(toc, total)'),
    '#37 PDF uses incremental resumable batch indexing without wiping FTS5'
  )
  assert.ok(
    pdfSrc.includes("addEventListener('wheel', onWheel, { passive: false })") &&
      !pdfSrc.includes('onWheel={') &&
      pdfSrc.includes('lastScrollTopRef') &&
      pdfSrc.includes('panRafRef') &&
      pdfSrc.includes('React.memo'),
    'PDF horizontal scrolling should use non-passive eased wheel, rAF panning, and skip vertical work on horizontal scroll'
  )
  assert.ok(pdfSrc.includes('marqueeCleanupRef'), '#38 PDF window-level marquee cleanup')

  const rightSrc = fs.readFileSync(path.resolve('src/renderer/src/components/RightDrawer.tsx'), 'utf8')
  assert.ok(
    rightSrc.includes('abortLlmStream') &&
      rightSrc.includes('sessionOpRef') &&
      rightSrc.includes('activeReqRef') &&
      rightSrc.includes('startTutorChat'),
    '#36/#38 RightDrawer uses main-process TutorChat with session locking and unmount abort'
  )

  const outlineSrc = fs.readFileSync(path.resolve('src/renderer/src/components/ReaderOutline.tsx'), 'utf8')
  assert.ok(outlineSrc.includes('AbortController') && outlineSrc.includes('abortLlmStream'), '#36 ReaderOutline aborts in-flight requests on doc switch/unmount')

  const anchorSrc = fs.readFileSync(path.resolve('src/renderer/src/engine/anchorUtils.ts'), 'utf8')
  assert.ok(anchorSrc.includes('endBlockIndex') && anchorSrc.includes('endBlockOffset'), '#38 cross-block flow anchor support')
})

test('Markdown extended syntax (#28): Callouts, CJK bold emphasis boundaries, and Mermaid diagrams', async () => {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { renderMarkdownWithMath } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')

    const sample = [
      '> [!note] 核心提示',
      '> 这里是提示正文。',
      '',
      '> [!example]- 展开查看示例',
      '> 示例内容 1',
      '',
      '> [!warning]+ 注意事项',
      '> 默认展开的警告。',
      '',
      '中文**“关键词”**测试，这是**（补充说明）**结束，以及**概念：**解释和**“A”**与**“B”**。',
      '',
      '`行内**不加粗**代码` 和公式 $a * b_1$',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[阅读] --> B[理解]',
      '```'
    ].join('\n')

    const html = renderMarkdownWithMath(sample)
    // Callouts
    assert.ok(html.includes('mb-callout-note') && html.includes('核心提示'), 'Note callout with custom title')
    assert.ok(!html.includes('[!note]') && !html.includes('[!example]') && !html.includes('[!warning]'), 'Raw [!type] markers must not leak')
    assert.ok(html.includes('<details class="mb-callout mb-callout-example"') && !html.includes('<details class="mb-callout mb-callout-example" data-callout="example" open>'), 'Collapsed callout uses closed <details>')
    assert.ok(html.includes('<details class="mb-callout mb-callout-warning" data-callout="warning" open>'), 'Expanded callout uses open <details>')

    // CJK bold emphasis boundaries
    assert.ok(html.includes('<strong>“关键词”</strong>'), 'Bold around Chinese quotes')
    assert.ok(html.includes('<strong>（补充说明）</strong>'), 'Bold around Chinese parens')
    assert.ok(html.includes('<strong>概念：</strong>'), 'Bold ending with Chinese colon before CJK text')
    assert.ok(html.includes('<strong>“A”</strong>') && html.includes('<strong>“B”</strong>'), 'Adjacent CJK bolds')
    assert.ok(html.includes('<code>行内**不加粗**代码</code>'), 'Inline code must preserve literal **')
    assert.ok(html.includes('katex'), 'Math must still render with KaTeX')

    // Mermaid placeholder
    assert.ok(
      html.includes('class="mb-mermaid-block"') && html.includes('data-mermaid-source='),
      'Mermaid fenced block should produce renderable container'
    )
  } finally {
    await server.close()
  }

  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  const mdViewSrc = fs.readFileSync(path.resolve('src/renderer/src/components/MarkdownView.tsx'), 'utf8')
  const paperCss = fs.readFileSync(path.resolve('src/renderer/src/styles/paper.css'), 'utf8')
  assert.ok(flowSrc.includes('renderMermaidInContainer') && mdViewSrc.includes('renderMermaidInContainer'))
  assert.ok(paperCss.includes('.mb-callout') && paperCss.includes('.mb-mermaid-block'))
})

test('Obsidian [[#Heading]] internal heading links & standard # anchors render cleanly and wire to virtualized TOC jumps', async () => {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { renderMarkdownWithMath } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')
    const md = [
      '[[#第 1 章｜导航系统全景：机器人如何从起点走到终点]]',
      '[[#第 1 章｜导航系统全景：机器人如何从起点走到终点|查看全景]]',
      '[[其他文档|跨文档引用]]',
      '`[[#代码块中不转换]]`',
      '![[embed-not-wikilink.png]]'
    ].join('\n\n')
    const html = renderMarkdownWithMath(md)

    assert.ok(
      html.includes('class="mb-internal-link"') &&
        html.includes('data-heading-target="第 1 章｜导航系统全景：机器人如何从起点走到终点"') &&
        html.includes('>第 1 章｜导航系统全景：机器人如何从起点走到终点</a>'),
      'Obsidian [[#Heading]] should render as clean internal link'
    )
    assert.ok(html.includes('>查看全景</a>'), 'Obsidian [[#Heading|Alias]] should display alias text')
    assert.ok(!html.includes('[[#第 1 章'), 'Raw [[#...]] brackets should not leak into rendered text')
    assert.ok(html.includes('class="mb-wikilink-unresolved"') && html.includes('>跨文档引用</span>'))
    assert.ok(html.includes('<code>[[#代码块中不转换]]</code>'), 'Inline code must preserve literal [[#...]]')
    assert.ok(html.includes('![[embed-not-wikilink.png]]'), 'Image embeds ![[...]] must not be matched as heading links')
  } finally {
    await server.close()
  }

  const parserSrc = fs.readFileSync(path.resolve('src/renderer/src/engine/docParser.ts'), 'utf8')
  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  const buildYml = fs.readFileSync(path.resolve('.github/workflows/build.yml'), 'utf8')
  assert.ok(parserSrc.includes('resolveTocHeadingId') && parserSrc.includes('data-toc-id'))
  assert.ok(flowSrc.includes('jumpToHeadingId') && flowSrc.includes("getAttribute('data-toc-id')"))
  assert.ok(buildYml.includes("'fix/**'") && buildYml.includes('verify_ubuntu'))
})

test('Settings modal and shared appearance controls align with desktop UI font scale (#40)', () => {
  const settingsSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
  const globalCss = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')

  assert.ok(settingsSrc.includes('settings-modal') && settingsSrc.includes('settings-modal-title'))
  assert.ok(!/fontSize:\s*1[012](?:\.\d+)?/.test(settingsSrc), 'SettingsModal should avoid hardcoded small inline font sizes')
  const tokens = fs.readFileSync(path.resolve('src/renderer/src/styles/tokens.css'), 'utf8')
  for (const [selector, px] of [
    ['.settings-tab-btn', 14], ['.settings-modal .form-textarea', 14], ['.form-label', 13.5],
    ['.preset-chip', 13], ['.font-tile-name', 12.5], ['.paper-swatch', 12.5]
  ]) {
    const token = `--ui-text-${String(px).replace('.', '-')}`
    const declaration = globalCss.split(`${selector} {`)[1]?.split('}')[0]
    assert.ok(declaration?.includes(`font-size: var(${token})`), `${selector} should scale from ${px}px`)
    assert.ok(tokens.includes(`${token}: calc(${px}px * var(--ui-font-scale))`))
  }
})

// Replay is tested at the actual HTTP boundary, not just the prompt builder.
test('Tutor replays the exact previous request after restart and rolls over before the input cap', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const server = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-replay-'))
  const dbPath = path.join(root, 'library.db')
  const originalFetch = globalThis.fetch
  let db
  try {
    const { TutorChat } = await server.ssrLoadModule('/src/main/tutorChat.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const { estimateMessageTokens, tutorBudget } = await server.ssrLoadModule('/src/main/tutorContext.ts')
    const { DEFAULT_PROMPTS } = await server.ssrLoadModule('/src/shared/defaultPrompts.ts')
    const config = { baseUrl: 'http://localhost:4000/v1', model: 'fixture', apiKey: '', maxTokens: null }
    const settings = { getRuntimeConfig: () => config, getPublicSettings: () => ({ customPrompts: DEFAULT_PROMPTS }) }
    const requests = []
    let failNext = false
    let waitForAbort
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body))
      if (failNext) { failNext = false; return new Response('temporary error', { status: 503 }) }
      if (waitForAbort) return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
        waitForAbort()
      })
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Fixture answer [原文 1]. ' + 'result '.repeat(63) }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
    }
    db = new LibraryDatabase(dbPath, root)
    const doc = db.insertDocument({ id: 'fixture', title: 'Fixture', format: 'pdf', filePath: 'files/book.pdf', fileHash: 'v1' })
    db.replaceChunks(doc.id, Array.from({ length: 100 }, (_, i) => ({
      chunkIndex: i, pageNumber: i + 1, headingPath: `Page ${i + 1}`,
      content: `chapter${i + 1} evidence phrase ` + 'repeat '.repeat(57)
    })))
    const session = db.createChatSession(doc.id)
    const gateway = new LlmGateway(settings, root)
    const ask = async (question, page = 1, error = false) => {
      const events = []
      await new TutorChat(db, gateway, settings).start({ requestId: crypto.randomUUID(), sessionId: session.id,
        question, currentPage: page, includeFullText: true, enableWebSearch: false }, (event) => events.push(event))
      assert.equal(events.at(-1).type, error ? 'error' : 'done', JSON.stringify(events.at(-1)))
    }
    await ask('What is chapter1?')
    db.close()
    db = new LibraryDatabase(dbPath, root)
    await ask('Follow up on chapter1')
    assert.deepEqual(requests[1].messages.slice(0, requests[0].messages.length), requests[0].messages)
    assert.equal(requests[1].messages.at(-1).content.includes('chapter1 evidence phrase'), false)
    assert.ok(requests[1].messages.at(-1).content.includes('[原文 1]'))
    failNext = true
    await ask('chapter1 temporary failure', 1, true)
    await ask('chapter1 continue')
    assert.deepEqual(requests[3].messages.slice(0, requests[1].messages.length), requests[1].messages,
      JSON.stringify({ sizes: requests.map(({ messages }) => messages.map(estimateMessageTokens)),
        budget: tutorBudget(config.model, null, false, false).inputBudget }))
    assert.ok(!JSON.stringify(requests[3].messages).includes('temporary failure'))
    const saved = db.getTutorReplay(session.id)
    const tutor = new TutorChat(db, gateway, settings)
    const started = new Promise((resolve) => { waitForAbort = resolve })
    const canceledEvents = []
    const pending = tutor.start({ requestId: 'cancel-this-turn', sessionId: session.id,
      question: 'cancel marker', currentPage: 1, includeFullText: true, enableWebSearch: false },
    (event) => canceledEvents.push(event))
    await started
    tutor.abort('cancel-this-turn')
    await pending
    waitForAbort = undefined
    assert.ok(canceledEvents.every(({ type }) => type !== 'done'))
    assert.deepEqual(db.getTutorReplay(session.id), saved)
    for (let i = 0; i < 18; i++) await ask(`chapter${i + 5} ${'detail '.repeat(25)}`, i + 5)
    const budget = tutorBudget(config.model, null, false, false).inputBudget
    assert.ok(requests.every(({ messages }) => messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0) <= budget))
    const firstRollover = requests.find(({ messages }) => messages.some((m) => m.content.includes('较早对话摘录')))
    assert.ok(firstRollover)
    assert.ok(firstRollover.messages.slice(1, -1).every((message) => !message.content.includes('[原文 1]')))
    assert.ok(requests.slice(5).every(({ messages }) => !JSON.stringify(messages).includes('cancel marker')))
    assert.ok(db.getTutorReplay(session.id).generation > 1)
    assert.ok(db.listChatMessages(session.id).length > 30)
  } finally {
    globalThis.fetch = originalFetch
    db?.close()
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('PDF batch index resumes, keeps page references, and never returns an oversized document as full context', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-pdf-index-'))
  const dbPath = path.join(root, 'library.sqlite')
  let db = new LibraryDatabase(dbPath, root)
  try {
    const doc = db.insertDocument({ id: 'long', title: 'Long PDF', format: 'pdf', filePath: 'files/book.pdf', fileHash: 'hash' })
    db.replaceChunks(doc.id, [{ chunkIndex: 0, pageNumber: 1, headingPath: null, content: 'legacy text' }])
    assert.equal(db.getPdfIndexNextPage(doc.id), 1)
    assert.equal(db.appendPdfIndexBatch(doc.id, 1, Array(9).fill('oversized batch')), false)
    assert.equal(db.getChunks(doc.id)[0].content, 'legacy text')
    for (let first = 1; first <= 1200; first += 8) {
      const batch = Array.from({ length: 8 }, (_, i) => `${'chapter text '.repeat(150)} markerpage${first + i} 超长文档索引`)
      assert.equal(db.appendPdfIndexBatch(doc.id, first, batch, 1200), true)
      if (first === 1) {
        db.close()
        db = new LibraryDatabase(dbPath, root)
        assert.equal(db.getPdfIndexNextPage(doc.id), 9)
        assert.equal(db.getTutorChunks(doc.id, true, 100_000).allowFullText, false)
      }
    }
    assert.equal(db.getPdfIndexNextPage(doc.id), 1201)
    assert.equal(db.appendPdfIndexBatch(doc.id, 17, ['stale batch']), false)
    assert.equal(db.getChunks(doc.id).some((c) => c.content.includes('legacy text')), false)
    const context = db.getTutorChunks(doc.id, true, 4200)
    assert.equal(context.allowFullText, false)
    assert.ok(context.chunks.length <= 14)
    assert.ok(context.chunks.some((c) => c.pageNumber > 1100))
    assert.ok(db.searchChunks(doc.id, 'markerpage1198', 3).some((c) => c.pageNumber === 1198))
    assert.ok(db.getPageChunks(doc.id, 1198, 4).some((c) => c.pageNumber === 1198))
    assert.ok(db.searchChunks(doc.id, '文档索引在哪里', 3).length > 0)
    const short = db.insertDocument({ id: 'short', title: 'Short PDF', format: 'pdf', filePath: 'files/short.pdf', fileHash: 'short' })
    assert.equal(db.appendPdfIndexBatch(short.id, 1, ['a short page', ''], 2), true)
    assert.equal(db.getPdfIndexNextPage(short.id), 3)
    assert.equal(db.getTutorChunks(short.id, true, 4200).allowFullText, true)
  } finally {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Tutor estimates tokens without UTF-8 byte inflation and keeps 20KB multi-chunk docs in full-text mode', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const { buildTutorContext, clipTokens, estimateTextTokens, tutorBudget } = await importTypeScript('../src/main/tutorContext.ts')
  assert.ok(tutorBudget('deepseek-flash', null, false, false).inputBudget > 40_000)
  assert.ok(tutorBudget('openai/gpt-4o', null, false, false).inputBudget > 40_000)
  assert.ok(tutorBudget('fixture', null, false, false).inputBudget < 8_000)

  const chineseSample = '深度缓存与上下文窗口预算测试。'.repeat(440) // ~20KB UTF-8, ~6.6K chars
  assert.ok(Buffer.byteLength(chineseSample, 'utf8') > 18_000)
  assert.ok(estimateTextTokens(chineseSample) < 8_000)
  assert.ok(estimateTextTokens(clipTokens(chineseSample, 120)) <= 120)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-fulltext-budget-'))
  const dbPath = path.join(root, 'library.sqlite')
  const db = new LibraryDatabase(dbPath, root)
  try {
    const doc = db.insertDocument({ id: 'md-60', title: 'Large Markdown', format: 'markdown', filePath: 'files/doc.md', fileHash: 'm1' })
    const chunks = Array.from({ length: 60 }, (_, chunkIndex) => ({
      chunkIndex, pageNumber: null, headingPath: `Section ${Math.floor(chunkIndex / 5) + 1}`,
      content: `第 ${chunkIndex + 1} 段：` + '文档正文内容验证前缀缓存命中。'.repeat(8)
    }))
    db.replaceChunks(doc.id, chunks)
    const budget = tutorBudget('deepseek-flash', null, false, false)
    const fetched = db.getTutorChunks(doc.id, true, Math.floor(budget.inputBudget * 0.55) * 4)
    assert.equal(fetched.allowFullText, true)
    assert.equal(fetched.chunks.length, 60)

    const result = buildTutorContext({
      title: doc.title, instruction: 'Read carefully', chunks: fetched.chunks, history: [],
      includeFullText: fetched.allowFullText, inputBudget: budget.inputBudget,
      checkpoint: { summary: '', throughId: null }, question: '总结全篇要点', retrieve: () => []
    })
    assert.equal(result.mode, 'full')
  } finally {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Screenshot turns preserve TutorReplay text prefix without persisting base64 image payloads', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const server = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-image-replay-'))
  const dbPath = path.join(root, 'library.db')
  const originalFetch = globalThis.fetch
  let db
  try {
    const { TutorChat } = await server.ssrLoadModule('/src/main/tutorChat.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const { DEFAULT_PROMPTS } = await server.ssrLoadModule('/src/shared/defaultPrompts.ts')
    const capturesDir = path.join(root, 'captures')
    fs.mkdirSync(capturesDir, { recursive: true })
    fs.writeFileSync(path.join(capturesDir, 'crop.png'), Buffer.from('fake-png-binary-payload'))

    const config = { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', apiKey: 'test-key', maxTokens: null }
    const settings = { getRuntimeConfig: () => config, getPublicSettings: () => ({ customPrompts: DEFAULT_PROMPTS }) }
    const requests = []
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: `Answer ${requests.length}` }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
    }

    db = new LibraryDatabase(dbPath, root)
    const doc = db.insertDocument({ id: 'img-doc', title: 'Formula Doc', format: 'markdown', filePath: 'files/doc.md', fileHash: 'v1' })
    db.replaceChunks(doc.id, [{ chunkIndex: 0, pageNumber: 1, headingPath: 'Sec 1', content: 'Core equation E = mc^2.' }])
    const session = db.createChatSession(doc.id)
    const gateway = new LlmGateway(settings, root)
    const ask = async (question, imagePath = null) => {
      const events = []
      await new TutorChat(db, gateway, settings).start({
        requestId: crypto.randomUUID(), sessionId: session.id, question,
        imagePath, currentPage: 1, includeFullText: true, enableWebSearch: false
      }, (event) => events.push(event))
      assert.equal(events.at(-1).type, 'done', JSON.stringify(events.at(-1)))
    }

    await ask('Turn 1 text question')
    await ask('Turn 2 explain this screenshot', 'captures/crop.png')
    await ask('Turn 3 follow up')

    assert.equal(requests.length, 3)
    assert.ok(Array.isArray(requests[1].messages.at(-1).content))
    assert.ok(requests[1].messages.at(-1).content.some((part) => part.type === 'image_url'))

    const replay = db.getTutorReplay(session.id)
    assert.ok(replay)
    assert.equal(replay.generation, 1)
    assert.ok(!JSON.stringify(replay).includes('data:image'))
    assert.ok(!JSON.stringify(replay).includes(Buffer.from('fake-png-binary-payload').toString('base64')))
    assert.ok(JSON.stringify(replay).includes('本轮曾附带框选截图'))
    assert.ok(JSON.stringify(replay).includes('Answer 2'))

    assert.deepEqual(requests[2].messages.slice(0, requests[0].messages.length), requests[0].messages)
    assert.ok(requests[2].messages.every((m) => typeof m.content === 'string'))
    assert.ok(requests[2].messages.some((m) => m.role === 'assistant' && m.content === 'Answer 2'))
  } finally {
    globalThis.fetch = originalFetch
    db?.close()
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('LlmGateway sends stream_options.include_usage for OpenAI-compatible endpoints and falls back on 400', async () => {
  const server = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-usage-stream-'))
  const originalFetch = globalThis.fetch
  try {
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    let runtimeConfig = { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'test-key', maxTokens: null }
    const gateway = new LlmGateway({ getRuntimeConfig: () => runtimeConfig }, root)
    const calls = []

    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push({ url, body })
      if (String(url).includes('strict-proxy.example') && body.stream_options) {
        return new Response('unknown field: stream_options', { status: 400 })
      }
      return new Response(
        'data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 15, prompt_cache_hit_tokens: 96 } }) + '\n\ndata: [DONE]\n\n'
      )
    }

    const runOne = async (requestId) => {
      const events = []
      await gateway.streamChat({
        requestId,
        messages: [{ role: 'user', content: 'hi' }],
        usageRequested: true
      }, (ev) => events.push(ev))
      return events
    }

    // Case A: Non-OpenAI compatible provider (DeepSeek) receives stream_options and parses cache hit usage
    const dsEvents = await runOne('req-ds')
    const dsDone = dsEvents.find((e) => e.type === 'done')
    assert.ok(dsDone)
    assert.deepEqual(calls[0].body.stream_options, { include_usage: true })
    assert.deepEqual(dsDone.usage, { inputTokens: 120, cachedInputTokens: 96, outputTokens: 15 })

    // Case B: Strict endpoint rejecting stream_options retries automatically and remembers URL
    runtimeConfig = { baseUrl: 'https://strict-proxy.example/v1', model: 'custom-model', apiKey: 'test-key', maxTokens: null }
    const strict1 = await runOne('req-strict-1')
    assert.equal(strict1.at(-1).type, 'done')
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[1].body.stream_options, { include_usage: true })
    assert.equal(calls[2].body.stream_options, undefined)

    const strict2 = await runOne('req-strict-2')
    assert.equal(strict2.at(-1).type, 'done')
    assert.equal(calls.length, 4)
    assert.equal(calls[3].body.stream_options, undefined)
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Desktop package dependencies stay lean: renderer-only libraries are in devDependencies so app.asar excludes unused node_modules', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'))
  const runtimeDeps = new Set(Object.keys(pkg.dependencies ?? {}))

  // Renderer libraries are bundled by Vite into out/renderer and must not be duplicated into app.asar/node_modules
  for (const rendererOnly of ['mermaid', 'pdfjs-dist', 'lucide-react', 'react', 'react-dom', 'katex', 'mammoth', 'marked']) {
    assert.ok(!runtimeDeps.has(rendererOnly), `${rendererOnly} should live in devDependencies, not dependencies`)
    assert.ok(pkg.devDependencies?.[rendererOnly], `${rendererOnly} must remain in devDependencies`)
  }

  // Every non-builtin external runtime import in src/main or src/preload must be declared in dependencies
  const mainPreloadFiles = [
    ...fs.readdirSync(path.resolve('src/main')).map((f) => path.resolve('src/main', f)),
    ...fs.readdirSync(path.resolve('src/preload')).map((f) => path.resolve('src/preload', f))
  ].filter((f) => f.endsWith('.ts'))

  for (const file of mainPreloadFiles) {
    const src = fs.readFileSync(file, 'utf8')
    for (const m of src.matchAll(/^import\s+(?!type\b)[^;\n]*?\s+from\s+['"]([^.'"][^'"]*)['"]/gm)) {
      const mod = m[1]
      if (mod === 'electron' || mod.startsWith('node:')) continue
      const pkgName = mod.startsWith('@') ? mod.split('/').slice(0, 2).join('/') : mod.split('/')[0]
      assert.ok(runtimeDeps.has(pkgName), `${path.basename(file)} runtime import "${pkgName}" must be listed in dependencies`)
    }
  }
})

test('Markdown upward scroll hysteresis and anchor-none stability (#49)', async () => {
  const { computeVisibleRange } = await importTypeScript('../src/renderer/src/engine/flowVirtualizer.ts')
  const offsets = [0, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800]
  const heights = Array(10).fill(200)
  const totalHeight = 2000

  // Initially scrolled at y=1000..1500
  const prevRange = computeVisibleRange({ offsets, heights, totalHeight, scrollTop: 1000, viewportHeight: 500, overscanPx: 300 })
  // Simulate minor scroll shift within hysteresis band (overscan 300, hysteresis 400): edge sections stay mounted
  const stabilized = computeVisibleRange({
    offsets, heights, totalHeight, scrollTop: 1150, viewportHeight: 500, overscanPx: 300, hysteresisPx: 400, prevRange
  })
  assert.equal(stabilized.startIndex, prevRange.startIndex)
  assert.ok(stabilized.endIndex >= prevRange.endIndex)

  const paperCss = fs.readFileSync(path.resolve('src/renderer/src/styles/paper.css'), 'utf8')
  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  assert.match(paperCss, /overflow-anchor:\s*none/)
  assert.ok(flowSrc.includes('wasAboveViewport') && flowSrc.includes('compensatedScrollTopRef'))
})

test('Markdown-to-Markdown local links auto-import cleanly without cycles or blank-page navigation', async () => {
  const server = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
      load(id) {
        return id === '\0test-electron'
          ? 'export const app = { getVersion: () => "1.0.4", getPath: () => "" }; export const BrowserWindow = class {}; export const dialog = {}; export const ipcMain = { handle() {} }; export const nativeImage = {}; export const shell = {}; export const safeStorage = { isEncryptionAvailable: () => false }'
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-md-links-'))
  const srcDir = path.join(root, 'source')
  const filesDir = path.join(root, 'data', 'files')
  const capturesDir = path.join(root, 'data', 'captures')
  const exportsDir = path.join(root, 'data', 'exports')
  const pluginsDir = path.join(root, 'data', 'plugins')
  fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true })
  fs.mkdirSync(filesDir, { recursive: true })
  fs.mkdirSync(capturesDir, { recursive: true })
  fs.mkdirSync(exportsDir, { recursive: true })
  fs.mkdirSync(pluginsDir, { recursive: true })

  let db
  try {
    const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
    const { importLocalFiles } = await server.ssrLoadModule('/src/main/ipc.ts')
    const { sanitizeHtml } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')

    const noteA = path.join(srcDir, 'a.md')
    const noteB = path.join(srcDir, 'sub', '笔记 B.md')
    fs.writeFileSync(noteA, '# A\nSee [Note B](./sub/%E7%AC%94%E8%AE%B0%20B.md#核心要点)\nAnd [[sub/笔记 B|B别名]]', 'utf8')
    fs.writeFileSync(noteB, '# B\n## 核心要点\nBack to [Note A](../a.md)', 'utf8')

    db = new LibraryDatabase(path.join(root, 'data', 'library.db'), path.join(root, 'data'))
    const result = importLocalFiles([noteA], db, {
      rootDir: path.join(root, 'data'),
      filesDir,
      capturesDir,
      exportsDir,
      pluginsDir,
      dbPath: path.join(root, 'data', 'library.db'),
      settingsPath: path.join(root, 'data', 'settings.json')
    })
    assert.equal(result.imported.length, 1)
    assert.equal(result.imported[0].title, 'a')

    const allDocs = db.listDocuments()
    assert.equal(allDocs.length, 2, 'Linked B.md must be auto-imported into library without infinite cycle')
    const docB = allDocs.find((d) => d.title === '笔记 B')
    assert.ok(docB)

    const archivedA = fs.readFileSync(path.join(root, 'data', result.imported[0].filePath), 'utf8')
    const archivedB = fs.readFileSync(path.join(root, 'data', docB.filePath), 'utf8')
    assert.ok(archivedA.includes(`moonbeam-doc://${docB.id}#`))
    assert.ok(archivedB.includes(`moonbeam-doc://${result.imported[0].id}`))

    const sanitized = sanitizeHtml(`<a href="moonbeam-doc://${docB.id}#sec">Link</a>`)
    assert.ok(sanitized.includes(`href="moonbeam-doc://${docB.id}#sec"`))

    const mainIndexSrc = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8')
    assert.ok(mainIndexSrc.includes("on('will-navigate'") && mainIndexSrc.includes('setWindowOpenHandler'))
  } finally {
    db?.close()
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Character encoding detector decodes UTF-8, BOM, UTF-16LE/BE, and GB18030 Chinese TXT (#41)', async () => {
  const { decodeTextBytes } = await importTypeScript('../src/shared/textEncoding.ts')

  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('月光阅读器 UTF-8', 'utf8')])
  assert.deepEqual(decodeTextBytes(utf8Bom), { text: '月光阅读器 UTF-8', encoding: 'utf-8', bomDetected: true })

  const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('月光 UTF-16LE', 'utf16le')])
  assert.deepEqual(decodeTextBytes(utf16le), { text: '月光 UTF-16LE', encoding: 'utf-16le', bomDetected: true })

  // Valid GBK/GB18030 Chinese text ("中文测试内容") encoded directly without UTF-8: D6 D0 CE C4 B2 E2 CA D4 C4 DA C8 DD
  const gbkBytes = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0xc4, 0xda, 0xc8, 0xdd])
  const decodedGbk = decodeTextBytes(gbkBytes)
  assert.equal(decodedGbk.encoding, 'gb18030')
  assert.equal(decodedGbk.text, '中文测试内容')

  const manualGbk = decodeTextBytes(gbkBytes, 'gb18030')
  assert.equal(manualGbk.text, '中文测试内容')
})

test('In-document search engine finds matches across flow blocks and PDF pages (#42)', async () => {
  const { findAllTextMatches, searchFlowBlockRecords, searchPdfPageTexts } = await importTypeScript('../src/renderer/src/engine/findInDocument.ts')

  assert.deepEqual(findAllTextMatches('MoonBeam moonbeam', 'moon', false), [
    { start: 0, end: 4 },
    { start: 9, end: 13 }
  ])
  assert.deepEqual(findAllTextMatches('MoonBeam moonbeam', 'moon', true), [{ start: 9, end: 13 }])

  const flowHits = searchFlowBlockRecords([
    { sectionIndex: 0, blockIndex: 0, text: 'Alpha beta gamma' },
    { sectionIndex: 5, blockIndex: 12, text: 'Delta Beta epsilon Beta' }
  ], 'Beta', true)
  assert.equal(flowHits.length, 2)
  assert.equal(flowHits[0].sectionIndex, 5)
  assert.equal(flowHits[1].globalIndex, 1)

  const pdfHits = searchPdfPageTexts(['Page one', 'Page two Attention mechanism', 'Attention again'], 'attention', false)
  assert.equal(pdfHits.length, 2)
  assert.equal(pdfHits[0].pageNumber, 2)
  assert.equal(pdfHits[1].pageNumber, 3)

  const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
  assert.ok(appSrc.includes("key === 'f'") && appSrc.includes('FindBar'))
})

test('UI font scale persists independently of reader layout, including legacy settings (#66)', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-type-scale-'))
  try {
    const { SettingsStore } = await server.ssrLoadModule('/src/main/settings.ts')
    const file = path.join(root, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ fontSize: 19, paperWidth: 800, pdfFitWidth: true }))
    const store = new SettingsStore(file)
    assert.equal(store.getPublicSettings().uiFontScale, 100)
    for (const [input, expected] of [[0, 50], [50, 50], [137, 137], [200, 200], [201, 200], [NaN, 100]]) {
      store.saveSettings({ uiFontScale: input })
      const { uiFontScale, fontSize, paperWidth, pdfFitWidth } = new SettingsStore(file).getPublicSettings()
      assert.deepEqual([uiFontScale, fontSize, paperWidth, pdfFitWidth], [expected, 19, 800, true])
    }
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Independent vision model routes image requests without disturbing text models (#43)', async () => {
  const server = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-safe-storage',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
      load(id) {
        return id === '\0test-electron'
          ? 'export const safeStorage = { isEncryptionAvailable: () => false }'
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-vision-route-'))
  const originalFetch = globalThis.fetch
  const calls = []
  try {
    const { SettingsStore } = await server.ssrLoadModule('/src/main/settings.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const store = new SettingsStore(path.join(root, 'settings.json'))
    store.saveSettings({
      activeProviderId: 'deepseek',
      modelProviders: [
        { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', fastModel: 'deepseek-chat', apiKey: 'ds-key', builtin: true },
        { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', fastModel: 'qwen-plus', visionModel: 'qwen-vl-max', apiKey: 'qwen-key', builtin: true }
      ],
      visionProviderId: 'qwen',
      visionModelOverride: 'qwen-vl-max-latest'
    })

    const visionCfg = store.getVisionRuntimeConfig()
    assert.equal(visionCfg.providerId, 'qwen')
    assert.equal(visionCfg.model, 'qwen-vl-max-latest')
    assert.equal(visionCfg.apiKey, 'qwen-key')

    const gateway = new LlmGateway(store, root)
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) })
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
    }

    await gateway.streamChat({ requestId: 'txt-1', messages: [{ role: 'user', content: 'hi' }] }, () => {})
    await gateway.streamChat({ requestId: 'img-1', messages: [{ role: 'user', content: 'explain' }], imageBase64: 'data:image/png;base64,AAAA' }, () => {})

    assert.equal(calls.length, 2)
    assert.equal(calls[0].body.model, 'deepseek-chat')
    assert.equal(calls[0].auth, 'Bearer ds-key')
    assert.ok(calls[0].url.includes('deepseek.com'))

    assert.equal(calls[1].body.model, 'qwen-vl-max-latest')
    assert.equal(calls[1].auth, 'Bearer qwen-key')
    assert.ok(calls[1].url.includes('dashscope.aliyuncs.com'))
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function releasePageResponse(url, init) {
  return Object.defineProperty(new Response(null, init), 'url', { value: url })
}

test('Update checker reads the release page before requesting optional tag-specific details (#57)', async (t) => {
  const { buildUpdateManifest, packageNames, verifyReleaseInventory } = await import('../scripts/ci-packages.mjs')
  const server = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { checkLatestRelease } = await server.ssrLoadModule('/src/main/updater.ts')
    const version = '1.2.3', tag = `v${version}`, repo = 'yelle233/MoonBeam'
    const base = `https://github.com/${repo}/releases`
    const installers = ['windows-x64', 'macos-arm64', 'macos-x64', 'linux-amd64']
      .flatMap(target => packageNames(target, version))
      .map(name => ({ name, size: 123, state: 'uploaded' }))
    const release = { tagName: tag, name: 'MoonBeam 1.2.3', body: '修复阅读进度', assets: installers }
    const manifest = buildUpdateManifest(release, version, repo)
    const uploaded = [...installers, { name: 'latest.json', size: 1024, state: 'uploaded' }]
    assert.deepEqual(buildUpdateManifest({ ...release, assets: uploaded }, version, repo), manifest, 'draft retry excludes the manifest itself')
    assert.throws(() => buildUpdateManifest({ ...release, assets: installers.slice(1) }, version, repo), /Missing:/)
    assert.throws(() => verifyReleaseInventory(installers, version, tag, { withManifest: true }), /Missing: latest.json/)
    verifyReleaseInventory(uploaded, version, tag, { withManifest: true })

    const tagUrl = `${base}/tag/${tag}`
    const check = async (options = {}, manifestResponse, page = releasePageResponse(tagUrl)) => {
      const requests = []
      const result = await checkLatestRelease({
        currentVersion: '1.0.5', ...options,
        fetchImpl: async (url, init) => {
          requests.push([init.method, url])
          return requests.length === 1 ? page : manifestResponse
        }
      })
      const expected = [['HEAD', `${base}/latest`]]
      if (manifestResponse) expected.push(['GET', `${base}/download/${tag}/latest.json`])
      assert.deepEqual(requests, expected)
      return result
    }
    for (const [platform, arch, suffix] of [
      ['win32', 'x64', 'windows-x64.exe'], ['darwin', 'arm64', 'macos-arm64.dmg'],
      ['darwin', 'x64', 'macos-x64.dmg'], ['linux', 'x64', 'linux-amd64.deb']
    ]) {
      const res = await check({ platform, arch }, Response.json(manifest))
      assert.equal(res.status, 'update-available')
      assert.equal(res.latestVersion, version)
      assert.equal(res.releaseNotes, release.body)
      assert.equal(res.releaseName, release.name)
      assert.equal(res.htmlUrl, `${base}/tag/${tag}`)
      assert.equal(res.asset?.url, `${base}/download/${tag}/MoonBeam-${version}-${suffix}`)
    }
    for (const currentVersion of [version, '2.0.0']) {
      assert.equal((await check({ currentVersion })).status, 'up-to-date')
    }
    for (const optional of [
      new Response(null, { status: 404 }), new Response('Not JSON'),
      Response.json({ ...manifest, tag_name: 'v9.0.0' })
    ]) {
      const res = await check({}, optional)
      assert.equal(res.status, 'update-available')
      assert.equal(res.latestVersion, version)
      assert.equal(res.htmlUrl, tagUrl)
      assert.equal(res.asset, undefined)
    }
    assert.equal((await check({}, undefined, releasePageResponse('https://github.com/login'))).status, 'error')
    const denied = await check({}, undefined, releasePageResponse(tagUrl, { status: 403 }))
    assert.match(denied.error, /被拒绝.*403/)
    const now = Date.UTC(2026, 11, 5, 12)
    t.mock.method(Date, 'now', () => now)
    const limited = await check({}, undefined, releasePageResponse(tagUrl, { status: 429, headers: { 'Retry-After': '60' } }))
    assert.ok(limited.error.includes(new Date(now + 60_000).toLocaleString('zh-CN', { hour12: false })))
  } finally {
    await server.close()
  }
})

test('Update checker compares semver, selects platform assets, and contributors metadata exist (#39, #51)', async () => {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { compareSemver, selectPlatformReleaseAsset, checkLatestRelease, fetchRepoContributors } = await server.ssrLoadModule('/src/main/updater.ts')
    const { CORE_CONTRIBUTORS } = await server.ssrLoadModule('/src/shared/contributors.ts')

    assert.equal(compareSemver('v1.0.5', '1.0.4'), 1)
    assert.equal(compareSemver('1.0.4', 'v1.0.4'), 0)
    assert.equal(compareSemver('1.0.3', '1.0.4'), -1)

    const sampleAssets = [
      { name: 'MoonBeam-1.0.5-windows-x64.exe', browser_download_url: 'https://example.com/win.exe', size: 100 },
      { name: 'MoonBeam-1.0.5-macos-arm64.dmg', browser_download_url: 'https://example.com/mac-arm.dmg', size: 100 },
      { name: 'MoonBeam-1.0.5-macos-x64.dmg', browser_download_url: 'https://example.com/mac-x64.dmg', size: 100 },
      { name: 'MoonBeam-1.0.5-linux-amd64.deb', browser_download_url: 'https://example.com/linux.deb', size: 100 }
    ]
    assert.equal(selectPlatformReleaseAsset(sampleAssets, 'win32', 'x64')?.name, 'MoonBeam-1.0.5-windows-x64.exe')
    assert.equal(selectPlatformReleaseAsset(sampleAssets, 'darwin', 'arm64')?.name, 'MoonBeam-1.0.5-macos-arm64.dmg')
    assert.equal(selectPlatformReleaseAsset(sampleAssets, 'darwin', 'x64')?.name, 'MoonBeam-1.0.5-macos-x64.dmg')
    assert.equal(selectPlatformReleaseAsset(sampleAssets, 'linux', 'x64')?.name, 'MoonBeam-1.0.5-linux-amd64.deb')

    const offlineRes = await checkLatestRelease({
      currentVersion: '1.0.4',
      fetchImpl: async () => { throw new Error('offline') }
    })
    assert.equal(offlineRes.status, 'error')
    assert.ok(CORE_CONTRIBUTORS.some((c) => c.login === 'yelle233'))

    const liveContributors = await fetchRepoContributors({
      currentVersion: '1.0.4',
      fetchImpl: async () => new Response(JSON.stringify([
        { login: 'yelle233', html_url: 'https://github.com/yelle233', type: 'User' },
        { login: 'dependabot[bot]', html_url: 'https://github.com/apps/dependabot', type: 'Bot' },
        { login: 'new-contributor', html_url: 'https://github.com/new-contributor', type: 'User' }
      ]), { status: 200 })
    })
    assert.equal(liveContributors.fromNetwork, true)
    assert.deepEqual(liveContributors.list.map((c) => c.login), ['yelle233', 'new-contributor'])

    const fallbackContributors = await fetchRepoContributors({
      currentVersion: '1.0.4',
      fetchImpl: async () => new Response('rate limited', { status: 403 })
    })
    assert.equal(fallbackContributors.fromNetwork, false)
    assert.deepEqual(fallbackContributors.list.map((c) => c.login), CORE_CONTRIBUTORS.map((c) => c.login))

    const settingsSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
    assert.ok(settingsSrc.includes('segmented-control') && settingsSrc.includes('主力模型') && settingsSrc.includes('视觉模型'))
    assert.ok(settingsSrc.includes('沿用主力模型'))
    assert.ok(settingsSrc.includes('is-spinning') && settingsSrc.includes('正在检查') && !settingsSrc.includes('正在检查…'))
    assert.ok(settingsSrc.includes('getContributors'))
  } finally {
    await server.close()
  }
})

test('Cross-platform plugin validation, lifecycle, permissions, and official example (#52)', async () => {
  const { validatePluginManifest } = await importTypeScript('../src/shared/plugins.ts')
  const server = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
      load(id) {
        return id === '\0test-electron'
          ? 'export const app = { getAppPath: () => process.cwd() }'
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })

  const badManifest = validatePluginManifest({ id: '../evil', name: 'Bad', version: '1.0.0', permissions: [] })
  assert.equal(badManifest.ok, false)

  const exampleManifestPath = path.resolve('examples/reading-companion-plugin/manifest.json')
  const exampleManifest = JSON.parse(fs.readFileSync(exampleManifestPath, 'utf8'))
  const validatedExample = validatePluginManifest(exampleManifest)
  assert.equal(validatedExample.ok, true)

  assert.ok(fs.existsSync(path.resolve('docs/plugins/SDK_REFERENCE.md')))
  assert.ok(fs.existsSync(path.resolve('docs/plugins/TUTORIAL.md')))
  assert.ok(fs.existsSync(path.resolve('docs/plugins/registry.json')))

  const tempPluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-plugins-'))
  try {
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    let safeMode = false
    const mockSettings = { getPublicSettings: () => ({ pluginSafeMode: safeMode, pluginRegistryUrl: '' }) }
    const mockLlm = { streamChat: async () => {} }
    const manager = new PluginManager(tempPluginsDir, mockSettings, mockLlm)

    const installed = manager.installFromLocalDir(path.resolve('examples/reading-companion-plugin'), 'local')
    assert.equal(installed.manifest.id, 'moonbeam-reading-companion')
    assert.equal(manager.listInstalled().length, 1)

    const bundle = manager.readBundle('moonbeam-reading-companion')
    assert.ok(bundle && bundle.mainCode.includes('registerPopoverAction'))

    manager.saveConfig('moonbeam-reading-companion', { count: 3 })
    assert.deepEqual(manager.getConfig('moonbeam-reading-companion'), { count: 3 })

    // Permission check: example plugin does NOT declare network:fetch
    const blockedFetch = await manager.proxyFetch('moonbeam-reading-companion', 'https://example.com')
    assert.equal(blockedFetch.ok, false)
    assert.equal(blockedFetch.status, 403)

    // Safe mode blocks privileged proxy calls even with permission
    safeMode = true
    const safeBlockedAi = await manager.proxyAiComplete('moonbeam-reading-companion', 'hello')
    assert.equal(safeBlockedAi.ok, false)
    safeMode = false

    manager.setEnabled('moonbeam-reading-companion', false)
    assert.equal(manager.listInstalled()[0].enabled, false)

    manager.uninstall('moonbeam-reading-companion')
    assert.equal(manager.listInstalled().length, 0)

    const zlib = await import('node:zlib')
    const buildZip = (files) => {
      const localChunks = []
      const cdChunks = []
      let offset = 0
      for (const [name, content] of files) {
        const nameBuf = Buffer.from(name, 'utf8')
        const raw = Buffer.from(content, 'utf8')
        const deflated = zlib.deflateRawSync(raw)
        const lh = Buffer.alloc(30)
        lh.writeUInt32LE(0x04034b50, 0)
        lh.writeUInt16LE(20, 4)
        lh.writeUInt16LE(8, 8)
        lh.writeUInt32LE(deflated.length, 18)
        lh.writeUInt32LE(raw.length, 22)
        lh.writeUInt16LE(nameBuf.length, 26)
        localChunks.push(lh, nameBuf, deflated)

        const cd = Buffer.alloc(46)
        cd.writeUInt32LE(0x02014b50, 0)
        cd.writeUInt16LE(20, 4)
        cd.writeUInt16LE(20, 6)
        cd.writeUInt16LE(8, 10)
        cd.writeUInt32LE(deflated.length, 20)
        cd.writeUInt32LE(raw.length, 24)
        cd.writeUInt16LE(nameBuf.length, 28)
        cd.writeUInt32LE(offset, 42)
        cdChunks.push(cd, nameBuf)
        offset += 30 + nameBuf.length + deflated.length
      }
      const cdBuf = Buffer.concat(cdChunks)
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(files.length, 8)
      eocd.writeUInt16LE(files.length, 10)
      eocd.writeUInt32LE(cdBuf.length, 12)
      eocd.writeUInt32LE(offset, 16)
      return Buffer.concat([...localChunks, cdBuf, eocd])
    }

    const zipPath = path.join(tempPluginsDir, 'sample-zip-plugin.zip')
    fs.writeFileSync(
      zipPath,
      buildZip([
        [
          'wrapped-plugin/manifest.json',
          JSON.stringify({
            id: 'zip-sample-plugin',
            name: 'ZIP 示例插件',
            version: '1.0.0',
            description: 'zip install check',
            author: 'yelle233',
            permissions: ['ui:popover']
          })
        ],
        ['wrapped-plugin/main.js', 'module.exports = { onload() {} }']
      ])
    )
    const zipInstalled = manager.installFromZipFile(zipPath, 'local')
    assert.equal(zipInstalled.manifest.id, 'zip-sample-plugin')
    assert.ok(manager.readBundle('zip-sample-plugin')?.mainCode.includes('onload'))
    manager.uninstall('zip-sample-plugin')

    const badZipPath = path.join(tempPluginsDir, 'evil.zip')
    fs.writeFileSync(badZipPath, buildZip([['../evil.js', 'bad']]))
    assert.throws(() => manager.installFromZipFile(badZipPath, 'local'))

    // Marketplace zipUrl install + GitHub direct install + jsDelivr CDN fallback
    const { normalizeGithubRepoInput } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    assert.equal(normalizeGithubRepoInput('https://github.com/yelle233/MoonBeam-Plugins.git'), 'yelle233/MoonBeam-Plugins')
    assert.equal(normalizeGithubRepoInput('owner/my-plugin'), 'owner/my-plugin')
    assert.equal(normalizeGithubRepoInput('invalid'), null)

    const remoteZipBytes = fs.readFileSync(zipPath)
    const zipMarketInstalled = await manager.installFromMarketplace(
      {
        id: 'zip-sample-plugin',
        name: 'ZIP 示例插件',
        version: '1.0.0',
        description: 'zip url test',
        author: 'yelle233',
        permissions: ['ui:popover'],
        zipUrl: 'https://github.com/yelle233/sample-plugin/releases/download/v1.0.0/plugin.zip'
      },
      async () => new Response(remoteZipBytes, { status: 200 })
    )
    assert.equal(zipMarketInstalled.manifest.id, 'zip-sample-plugin')
    assert.equal(zipMarketInstalled.installSource, 'marketplace')
    manager.uninstall('zip-sample-plugin')

    const githubInstalled = await manager.installFromGithubRepo(
      'https://github.com/owner/zip-demo-plugin',
      async (url) => {
        if (String(url).endsWith('/releases/latest')) {
          return new Response(
            JSON.stringify({
              assets: [
                {
                  name: 'zip-demo-plugin.zip',
                  browser_download_url: 'https://github.com/owner/zip-demo-plugin/releases/download/v1.0.0/zip-demo-plugin.zip'
                }
              ]
            }),
            { status: 200 }
          )
        }
        if (String(url).endsWith('.zip')) {
          return new Response(remoteZipBytes, { status: 200 })
        }
        return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 })
      }
    )
    assert.equal(githubInstalled.manifest.id, 'zip-sample-plugin')
    manager.uninstall('zip-sample-plugin')

    const cdnManager = new PluginManager(
      tempPluginsDir,
      {
        getPublicSettings: () => ({
          pluginSafeMode: false,
          pluginRegistryUrl: 'https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json'
        })
      },
      mockLlm
    )
    const marketResult = await cdnManager.fetchMarketplaceIndex(async (url) => {
      if (String(url).includes('raw.githubusercontent.com')) {
        return new Response('blocked', { status: 503 })
      }
      return new Response(
        JSON.stringify({
          plugins: [
            {
              id: 'cdn-demo',
              name: 'CDN Demo',
              version: '1.0.0',
              description: 'from jsdelivr',
              author: 'dev',
              permissions: []
            }
          ]
        }),
        { status: 200 }
      )
    })
    assert.equal(marketResult.fromFallback, false)
    assert.equal(marketResult.entries[0]?.id, 'cdn-demo')

    const rightDrawerSrc = fs.readFileSync(path.resolve('src/renderer/src/components/RightDrawer.tsx'), 'utf8')
    assert.ok(!rightDrawerSrc.includes('window.confirm'), 'RightDrawer must not block Electron focus with window.confirm')
    assert.ok(rightDrawerSrc.includes('confirmDeleteSession') && rightDrawerSrc.includes('is-confirming'))
    const popoverSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SelectionPopover.tsx'), 'utf8')
    assert.ok(popoverSrc.includes('moonbeam:popover-action'))
    const settingsSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
    assert.ok(settingsSrc.includes('role="switch"') && settingsSrc.includes('mb-switch') && settingsSrc.includes('PluginMarketplaceModal'))
    assert.ok(settingsSrc.includes('checkPluginUpdates') && settingsSrc.includes('openExternal'))
    const marketModalSrc = fs.readFileSync(path.resolve('src/renderer/src/components/PluginMarketplaceModal.tsx'), 'utf8')
    assert.ok(marketModalSrc.includes('installGithubPlugin') && marketModalSrc.includes('MoonBeam-Plugins'))
    assert.ok(marketModalSrc.includes('PAGE_SIZE') && marketModalSrc.includes('createPortal'))
    assert.ok(marketModalSrc.includes('openExternal') && marketModalSrc.includes('checkPluginUpdates'))
  } finally {
    await server.close()
    fs.rmSync(tempPluginsDir, { recursive: true, force: true })
  }
})

test('Plugin semver comparison, homepage resolution, dual-source update checking and upgrading', async () => {
  const {
    comparePluginSemver,
    extractGithubRepoFromUrl,
    resolvePluginHomepageUrl
  } = await importTypeScript('../src/shared/plugins.ts')

  // 1. comparePluginSemver
  assert.equal(comparePluginSemver('1.2.0', '1.1.9'), 1)
  assert.equal(comparePluginSemver('v1.0.4', '1.0.4'), 0)
  assert.equal(comparePluginSemver('1.0.0', '1.0.0-beta.1'), 1)
  assert.equal(comparePluginSemver('1.0.0-beta.2', '1.0.0-beta.1'), 1)
  assert.equal(comparePluginSemver('1.0.0', '1.0.1'), -1)

  // 2. extractGithubRepoFromUrl & resolvePluginHomepageUrl
  assert.equal(extractGithubRepoFromUrl('https://github.com/owner/repo'), 'owner/repo')
  assert.equal(extractGithubRepoFromUrl('https://github.com/owner/repo.git'), 'owner/repo')
  assert.equal(extractGithubRepoFromUrl('https://github.com/owner/repo/releases'), 'owner/repo')
  assert.equal(
    extractGithubRepoFromUrl('https://github.com/yelle233/MoonBeam/tree/main/examples/reading-companion-plugin'),
    null,
    'monorepo /tree/ subdirectory URLs must NOT resolve to the app repo'
  )
  assert.equal(extractGithubRepoFromUrl('https://github.com/yelle233/MoonBeam/blob/main/x.md'), null)
  assert.equal(extractGithubRepoFromUrl('javascript:alert(1)'), null)
  assert.equal(extractGithubRepoFromUrl('https://gitlab.com/owner/repo'), null)
  assert.equal(resolvePluginHomepageUrl({ repo: 'owner/repo' }), 'https://github.com/owner/repo')
  assert.equal(resolvePluginHomepageUrl({ homepage: 'https://example.com/p' }), 'https://example.com/p')
  assert.equal(resolvePluginHomepageUrl({}), null)

  const server = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
      load(id) {
        return id === '\0test-electron'
          ? 'export const app = { getAppPath: () => process.cwd() }'
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })

  const tempPluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-plugin-updates-'))
  try {
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    const zlib2 = await import('node:zlib')
    const buildZip = (files) => {
      const localChunks = []
      const cdChunks = []
      let offset = 0
      for (const [name, content] of files) {
        const nameBuf = Buffer.from(name, 'utf8')
        const raw = Buffer.from(content, 'utf8')
        const deflated = zlib2.deflateRawSync(raw)
        const lh = Buffer.alloc(30)
        lh.writeUInt32LE(0x04034b50, 0)
        lh.writeUInt16LE(20, 4)
        lh.writeUInt16LE(8, 8)
        lh.writeUInt32LE(deflated.length, 18)
        lh.writeUInt32LE(raw.length, 22)
        lh.writeUInt16LE(nameBuf.length, 26)
        localChunks.push(lh, nameBuf, deflated)
        const cd = Buffer.alloc(46)
        cd.writeUInt32LE(0x02014b50, 0)
        cd.writeUInt16LE(20, 4)
        cd.writeUInt16LE(20, 6)
        cd.writeUInt16LE(8, 10)
        cd.writeUInt32LE(deflated.length, 20)
        cd.writeUInt32LE(raw.length, 24)
        cd.writeUInt16LE(nameBuf.length, 28)
        cd.writeUInt32LE(offset, 42)
        cdChunks.push(cd, nameBuf)
        offset += 30 + nameBuf.length + deflated.length
      }
      const cdBuf = Buffer.concat(cdChunks)
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(files.length, 8)
      eocd.writeUInt16LE(files.length, 10)
      eocd.writeUInt32LE(cdBuf.length, 12)
      eocd.writeUInt32LE(offset, 16)
      return Buffer.concat([...localChunks, cdBuf, eocd])
    }
    const buildPluginZip = (id, version, permissions = []) =>
      buildZip([
        [
          'manifest.json',
          JSON.stringify({
            id,
            name: `插件 ${id}`,
            version,
            description: 'update test',
            author: 'tester',
            permissions
          })
        ],
        ['main.js', 'module.exports = { onload() {} }']
      ])

    const mockLlm = { streamChat: async () => {} }
    const offlineFetch = async () => new Response('offline', { status: 503 })

    // 3a. Marketplace source: update-available + newPermissions
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm1'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('mkt-plugin', '1.0.0', ['ui:popover']), 'marketplace')
      const res = await manager.checkPluginUpdates({
        fetchImpl: offlineFetch,
        marketIndex: {
          entries: [{
            id: 'mkt-plugin',
            name: '插件 mkt-plugin',
            version: '2.0.0',
            description: 'newer',
            author: 'tester',
            permissions: ['ui:popover', 'network:fetch'],
            repo: 'octo/mkt-plugin'
          }],
          fromFallback: false
        }
      })
      const item = res.items['mkt-plugin']
      assert.equal(item.status, 'update-available')
      assert.equal(item.source, 'marketplace')
      assert.equal(item.latestVersion, '2.0.0')
      assert.deepEqual(item.newPermissions, ['network:fetch'])
      assert.equal(item.homepageUrl, 'https://github.com/octo/mkt-plugin')
    }

    // 3b. Marketplace source: up-to-date
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm2'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('mkt-plugin', '2.0.0'), 'marketplace')
      const res = await manager.checkPluginUpdates({
        fetchImpl: offlineFetch,
        marketIndex: {
          entries: [{
            id: 'mkt-plugin', name: 'x', version: '2.0.0', description: '', author: 'a', permissions: []
          }],
          fromFallback: false
        }
      })
      assert.equal(res.items['mkt-plugin'].status, 'up-to-date')
    }

    // 3c. GitHub source: update-available via releases/latest
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm3'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('gh-plugin', '1.0.0'), 'github', {
        repo: 'octo/gh-plugin',
        homepage: 'https://github.com/octo/gh-plugin'
      })
      const ghFetch = async (url) => {
        const u = String(url)
        if (u.endsWith('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v2.1.0',
              html_url: 'https://github.com/octo/gh-plugin/releases/tag/v2.1.0',
              assets: [{ name: 'gh-plugin.zip', browser_download_url: 'https://example.com/x.zip' }]
            }),
            { status: 200 }
          )
        }
        return new Response('not found', { status: 404 })
      }
      const res = await manager.checkPluginUpdates({
        fetchImpl: ghFetch,
        marketIndex: { entries: [], fromFallback: false }
      })
      const item = res.items['gh-plugin']
      assert.equal(item.status, 'update-available')
      assert.equal(item.source, 'github')
      assert.equal(item.latestVersion, '2.1.0')
      assert.equal(item.githubRepo, 'octo/gh-plugin')
      assert.equal(item.releaseUrl, 'https://github.com/octo/gh-plugin/releases/tag/v2.1.0')
    }

    // 3c-ii. GitHub source: raw manifest.json fallback when no release
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm3b'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('gh-raw-plugin', '1.0.0'), 'github', {
        repo: 'octo/gh-raw-plugin'
      })
      const ghFetch = async (url) => {
        const u = String(url)
        if (u.endsWith('/releases/latest')) return new Response('none', { status: 404 })
        if (u === 'https://api.github.com/repos/octo/gh-raw-plugin') {
          return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 })
        }
        if (u.includes('raw.githubusercontent.com/octo/gh-raw-plugin/main/manifest.json')) {
          return new Response(
            JSON.stringify({
              id: 'gh-raw-plugin', name: 'x', version: '1.5.0',
              description: '', author: 'a', permissions: ['ui:panel']
            }),
            { status: 200 }
          )
        }
        return new Response('not found', { status: 404 })
      }
      const res = await manager.checkPluginUpdates({
        fetchImpl: ghFetch,
        marketIndex: { entries: [], fromFallback: false }
      })
      const item = res.items['gh-raw-plugin']
      assert.equal(item.status, 'update-available')
      assert.equal(item.latestVersion, '1.5.0')
      assert.deepEqual(item.newPermissions, ['ui:panel'])
    }

    // 3d. Local plugin without repo/marketplace → unsupported
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm4'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('local-only', '1.0.0'), 'local')
      const res = await manager.checkPluginUpdates({
        fetchImpl: offlineFetch,
        marketIndex: { entries: [], fromFallback: true }
      })
      assert.equal(res.items['local-only'].status, 'unsupported')
    }

    // 3e. GitHub fetch error → error status
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm5'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('gh-err', '1.0.0'), 'github', { repo: 'octo/gh-err' })
      const res = await manager.checkPluginUpdates({
        fetchImpl: async () => { throw new Error('network down') },
        marketIndex: { entries: [], fromFallback: false }
      })
      const item = res.items['gh-err']
      assert.equal(item.status, 'error')
      assert.ok(item.error.length > 0)
    }

    // 4a. updateInstalledPlugin: marketplace upgrade preserves enabled:false, configs, repo/homepage
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm6'),
        {
          getPublicSettings: () => ({
            pluginSafeMode: false,
            pluginRegistryUrl: 'https://example.com/registry.json'
          })
        },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('mkt-upg', '1.0.0'), 'marketplace', {
        repo: 'octo/mkt-upg',
        homepage: 'https://github.com/octo/mkt-upg'
      })
      manager.setEnabled('mkt-upg', false)
      manager.saveConfig('mkt-upg', { token: 'keep-me', nested: { a: 1 } })
      const newZip = buildPluginZip('mkt-upg', '2.0.0', ['ui:popover'])
      const fetchImpl = async (url) => {
        const u = String(url)
        if (u === 'https://example.com/registry.json') {
          return new Response(
            JSON.stringify({
              plugins: [{
                id: 'mkt-upg', name: 'x', version: '2.0.0', description: '', author: 'a',
                permissions: ['ui:popover'], repo: 'octo/mkt-upg',
                zipUrl: 'https://example.com/mkt-upg.zip'
              }]
            }),
            { status: 200 }
          )
        }
        if (u === 'https://example.com/mkt-upg.zip') {
          return new Response(newZip, { status: 200 })
        }
        return new Response('not found', { status: 404 })
      }
      const updated = await manager.updateInstalledPlugin('mkt-upg', fetchImpl)
      assert.equal(updated.manifest.version, '2.0.0')
      assert.equal(updated.enabled, false, 'upgrade must preserve enabled:false')
      assert.deepEqual(manager.getConfig('mkt-upg'), { token: 'keep-me', nested: { a: 1 } })
      const rec = manager.listInstalled().find((p) => p.manifest.id === 'mkt-upg')
      assert.equal(rec.repo, 'octo/mkt-upg')
      assert.equal(rec.homepage, 'https://github.com/octo/mkt-upg')
    }

    // 4b. updateInstalledPlugin: GitHub-installed plugin upgrades via persisted repo
    {
      const manager = new PluginManager(
        path.join(tempPluginsDir, 'm7'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      manager.installFromZipBuffer(buildPluginZip('gh-upg', '1.0.0'), 'github', {
        repo: 'octo/gh-upg',
        homepage: 'https://github.com/octo/gh-upg'
      })
      const newZip = buildPluginZip('gh-upg', '2.0.0')
      const fetchImpl = async (url) => {
        const u = String(url)
        if (u.endsWith('/releases/latest')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v2.0.0',
              html_url: 'https://github.com/octo/gh-upg/releases/tag/v2.0.0',
              assets: [{ name: 'gh-upg.zip', browser_download_url: 'https://example.com/gh-upg.zip' }]
            }),
            { status: 200 }
          )
        }
        if (u === 'https://example.com/gh-upg.zip') return new Response(newZip, { status: 200 })
        if (u === 'https://api.github.com/repos/octo/gh-upg') {
          return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      }
      const updated = await manager.updateInstalledPlugin('gh-upg', fetchImpl)
      assert.equal(updated.manifest.version, '2.0.0')
      assert.equal(updated.installSource, 'github')
      assert.equal(updated.repo, 'octo/gh-upg')
    }

    // 5. SSR sanity: SettingsModal renders without document crash
    {
      const { SettingsModal } = await server.ssrLoadModule('/src/renderer/src/components/SettingsModal.tsx')
      const html = renderToStaticMarkup(createElement(SettingsModal, {
        open: true,
        initialTab: 'plugins',
        onClose: () => {},
        onSave: async () => {},
        settings: {
          activeProviderId: 'openai',
          modelProviders: [{ id: 'openai', label: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'm', fastModel: 'm', hasApiKey: false, apiKeyPreview: '', builtin: true }],
          searchProvider: 'duckduckgo', searxngUrl: '', closeBehavior: 'tray', customPrompts: {}, temperature: 0.5, maxTokens: null
        }
      }))
      assert.ok(html.includes('已安装'), 'plugins tab should render installed-plugins management view')
      assert.ok(html.includes('浏览社区市场'))
    }
  } finally {
    await server.close()
    fs.rmSync(tempPluginsDir, { recursive: true, force: true })
  }
})

test('Docsite: local Sphinx pages, images, notes and calendar targets survive removal of the source', async () => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } })
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-docsite-'))
  const source = path.join(temp, 'sphinx')
  const archive = path.join(temp, 'library')
  fs.cpSync(new URL('./fixtures/sphinx', import.meta.url), source, { recursive: true })
  fs.mkdirSync(path.join(archive, 'files'), { recursive: true })
  const database = path.join(archive, 'library.db')
  let db
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { importSphinxSite } = await server.ssrLoadModule('/src/main/sites/sphinxSite.ts')
    const { localSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(database, archive)
    // Exercise a failed initial import, followed by a successful retry with the same page IDs.
    const img = path.join(source, '_images/diagram.svg')
    fs.renameSync(img, img + '.saved')
    await assert.rejects(importSphinxSite(await localSiteSource(source), archive, db), /diagram\.svg/)
    const [pending] = db.listDocSites()
    const reserved = db.listSitePages(pending.id).map(page => page.id)
    assert.equal(pending.readyCount, 0)
    fs.renameSync(img + '.saved', img)
    const id = await importSphinxSite(await localSiteSource(source), archive, db)
    const pages = db.listSitePages(id)
    assert.deepEqual(pages.map(page => page.id), reserved)
    assert.equal(db.listDocSites()[0].readyCount, 2)
    const [home, guide] = pages.map(page => db.getDocument(page.id))
    const anchor = { kind: 'flow', blockIndex: 2, startOffset: 0, endOffset: 4, quote: '连接超时' }
    const note = db.createNote({ docId: guide.id, anchor, quoteText: anchor.quote, contentMd: '记住默认值' })
    db.recordReadingInterval(guide.id, Date.now() - 3000, Date.now())
    db.close(); db = null
    fs.rmSync(source, { recursive: true })
    db = new LibraryDatabase(database, archive)
    assert.equal(db.listDocuments().length, 0)
    assert.equal(db.listDocSites().length, 1)
    assert.equal(db.getDocument(guide.id).title, '配置指南')
    assert.ok(db.listReadingDays(new Date().toLocaleDateString('sv-SE').slice(0, 7)).some(day => day.docId === guide.id))
    assert.equal(db.listNotes(guide.id)[0].id, note.id)
    const html = fs.readFileSync(path.join(archive, home.filePath), 'utf8')
    assert.ok(html.includes(`moonbeam-doc://${guide.id}#site-anchor-api.connect`))
    const asset = /src="moonbeam-asset:\/\/(files\/[^\"]+)"/.exec(html)?.[1]
    assert.ok(asset && fs.existsSync(path.join(archive, asset)))
    const guideHtml = fs.readFileSync(path.join(archive, guide.filePath), 'utf8')
    assert.ok(guideHtml.includes('id="site-anchor-api.connect"') && guideHtml.includes(`moonbeam-doc://${home.id}#site-anchor-welcome`))
    assert.ok(!html.includes('<script') && !html.includes('站点菜单') && !guideHtml.includes('¶'))
    assert.ok(db.getChunks(guide.id).some(chunk => chunk.content.includes('连接超时默认为五秒')))
  } finally { db?.close(); await server.close(); fs.rmSync(temp, { recursive: true, force: true }) }
})

test('Docsite: incremental sync publishes the whole batch or discards it, preserving concurrent notes', async () => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } })
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-sync-'))
  const root = path.join(temp, 'source'), archive = path.join(temp, 'library'), database = path.join(archive, 'library.db')
  fs.cpSync(new URL('./fixtures/sphinx', import.meta.url), root, { recursive: true })
  fs.mkdirSync(path.join(archive, 'files'), { recursive: true })
  const guide = path.join(root, 'guide/index.html'), image = path.join(root, '_images/diagram.svg')
  const guideSource = fs.readFileSync(guide, 'utf8').replace('</main>', '<img src="../_images/diagram.svg"></main>')
  fs.writeFileSync(guide, guideSource)
  let db, reader
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { importSphinxSite, resyncSphinxSite } = await server.ssrLoadModule('/src/main/sites/sphinxSite.ts')
    const { localSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(database, archive)
    reader = new LibraryDatabase(database, archive)
    const id = await importSphinxSite(await localSiteSource(root), archive, db)
    const [a, b] = reader.listSitePages(id)
    const html = page => fs.readFileSync(path.join(archive, reader.getDocument(page.id).filePath), 'utf8')
    const assets = text => /src="moonbeam-asset:\/\/(files\/[^\"]+)"/.exec(text)[1]
    const files = () => fs.readdirSync(path.join(archive, 'files'), { recursive: true }).filter(name => fs.statSync(path.join(archive, 'files', name)).isFile()).sort()
    const snapshot = () => ({ site: reader.listDocSites(), nav: reader.listSitePages(id), files: files(), a: html(a), b: html(b), chunks: [reader.getChunks(a.id), reader.getChunks(b.id)] })
    const old = snapshot(), oldImage = fs.readFileSync(path.join(archive, assets(old.a)))
    const sync = (options = {}) => resyncSphinxSite(id, archive, db, options)
    fs.appendFileSync(image, '\n<!-- edited -->') // A's HTML did not change; it still depends on this image.
    fs.writeFileSync(guide, '<html><body>missing main</body></html>')
    let note
    await assert.rejects(sync({ onPrepared(page) {
      if (page !== a.path) return
      assert.equal(html(a), old.a)
      note = reader.createNote({ docId: a.id, contentMd: 'written during synchronization' })
    } }), /正文/)
    reader.close(); reader = new LibraryDatabase(database, archive)
    assert.deepEqual(snapshot(), old)
    assert.deepEqual(fs.readFileSync(path.join(archive, assets(old.a))), oldImage)
    assert.equal(reader.listNotes(a.id)[0].id, note.id)
    fs.writeFileSync(guide, guideSource.replace('五秒', '七秒'))
    const cancel = new AbortController()
    await assert.rejects(sync({ signal: cancel.signal, onPrepared: () => cancel.abort() }), /abort|取消/i)
    assert.deepEqual(snapshot(), old)
    await sync()
    const next = snapshot()
    assert.equal(next.site[0].revision, old.site[0].revision + 1)
    assert.notEqual(assets(next.a), assets(old.a)); assert.equal(assets(next.a), assets(next.b))
    assert.match(next.b, /七秒/); assert.ok(reader.searchChunks(b.id, '七秒', 5).some(c => c.content.includes('七秒')))
    assert.deepEqual(next.nav.map(p => p.id), [a.id, b.id])
    await sync(); assert.deepEqual(snapshot(), next, 'no-op sync does not churn revisions, archives or chunk IDs')
    fs.writeFileSync(path.join(root, 'searchindex.js'), 'Search.setIndex({"docnames":["index"]})')
    fs.unlinkSync(guide)
    await sync({ onPrepared() {
      if (!reader.listNotes(b.id).length) reader.createNote({ docId: b.id, contentMd: 'added after enumeration' })
    } })
    assert.deepEqual(reader.listSitePages(id).map(p => p.id), [a.id])
    assert.equal(reader.listNotes(b.id).length, 1); assert.ok(reader.getDocument(b.id).sourceRemoved); assert.match(html(b), /七秒/)
    assert.deepEqual(fs.readdirSync(path.join(archive, 'site-staging')), [])
  } finally { reader?.close(); db?.close(); await server.close(); fs.rmSync(temp, { recursive: true, force: true }) }
})

test('Docsite: restart cleans promoted files according to the committed revision', async () => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-recovery-'))
  fs.mkdirSync(path.join(root, 'files'))
  let db
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { importSphinxSite } = await server.ssrLoadModule('/src/main/sites/sphinxSite.ts')
    const { localSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { startSiteStage, recoverSiteStages } = await server.ssrLoadModule('/src/main/sites/siteStage.ts')
    const dbPath = path.join(root, 'library.db')
    db = new LibraryDatabase(dbPath, root)
    const id = await importSphinxSite(await localSiteSource(path.resolve('tests/fixtures/sphinx')), root, db)
    const page = db.siteSnapshot(id).pages.find(p => p.path === 'index.html')
    const newPath = `files/${page.id}-new.html`, changed = { id: page.id, path: page.path, order: page.order, title: page.title,
      inputs: JSON.parse(page.inputs), content: { filePath: newPath, hash: 'new' } }
    for (const commit of [false, true]) {
      const stage = await startSiteStage(root, id, db)
      const src = path.join(stage.dir, 'new.html'); fs.writeFileSync(src, '<p>new</p>'); stage.add(src, newPath)
      await stage.promote([page.filePath], () => {})
      if (commit) db.publishSiteDelta(id, 0, 'new site title', [changed], [], () => [], () => {}, [])
      // Simulate process exit after promote or COMMIT but before finish().
      db.close(); db = new LibraryDatabase(dbPath, root); await recoverSiteStages(root, db)
      assert.equal(db.getDocument(page.id).filePath, commit ? newPath : page.filePath)
      assert.equal(fs.existsSync(path.join(root, newPath)), commit)
      assert.equal(fs.existsSync(path.join(root, page.filePath)), !commit)
      assert.deepEqual(fs.readdirSync(path.join(root, 'site-staging')), [])
    }
  } finally { db?.close(); await server.close(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('Docsite: URL and directory sources produce the same offline links, navigation and atomic updates', async t => {
  const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-url-')), source = path.join(temp, 'source')
  fs.cpSync(new URL('./fixtures/sphinx', import.meta.url), source, { recursive: true })
  fs.mkdirSync(path.join(temp, 'files'))
  const index = path.join(source, 'index.html'), guide = path.join(source, 'guide/index.html')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('</head>', '<link rel="next" href="guide/"/></head>')
    .replace('站点菜单', fs.readFileSync(new URL('./fixtures/site-nav/menu.html', import.meta.url), 'utf8')))
  fs.writeFileSync(guide, fs.readFileSync(guide, 'utf8').replace('</head>', '<link rel="next" href="../api.html"/></head>'))
  fs.writeFileSync(path.join(source, 'api.html'), '<main><h1>API</h1><p id="release">hello</p></main>')
  fs.writeFileSync(path.join(source, 'searchindex.js'), 'Search.setIndex({"docnames":["api","guide","index"]})')
  const http = (await import('node:http')).default, { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  let fail, conditional = 0
  const requests = []
  t.mock.method(http, 'request', (url, opts, respond) => {
    assert.equal(url.origin, 'http://docs.example'); assert.ok(url.pathname.startsWith('/v1/'))
    const p = url.pathname.slice(4), file = path.join(source, p), req = new EventEmitter()
    requests.push([opts.method, p]); req.end = () => {
      let status = 200, bytes, headers = {}
      if (p === 'redirect') { status = 302; headers.location = '/v2/other' }
      else if (p === fail) status = 503
      else if (!fs.existsSync(file)) status = 404
      else {
        headers.etag = `"${fs.statSync(file).size}"`
        if (opts.headers['If-None-Match'] === headers.etag) { status = 304; conditional++ }
        else if (opts.method === 'GET') bytes = fs.readFileSync(file)
      }
      respond(Object.assign(Readable.from(bytes ? [bytes] : []), { statusCode: status, headers }))
    }; return req
  })
  let db
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { importSphinxSite, resyncSphinxSite } = await server.ssrLoadModule('/src/main/sites/sphinxSite.ts')
    const { localSiteSource, httpSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(path.join(temp, 'library.db'), temp)
    const remote = httpSiteSource('http://docs.example/v1/index.html#start')
    assert.equal(remote.root, 'http://docs.example/v1/')
    assert.equal(remote.resolve('index.html', '../v2/api.html'), null)
    assert.equal(remote.resolve('index.html', '/v1/guide/').relative, 'guide/index.html')
    await assert.rejects(remote.read('redirect'), /范围/)
    await assert.rejects(httpSiteSource('http://127.0.0.1/').read('index.html'), /公网/)
    const localId = await importSphinxSite(await localSiteSource(source), temp, db)
    const activity = []
    const remoteId = await importSphinxSite(remote, temp, db, undefined, event => activity.push(event))
    // The homepage links to api.html; guide has the alternate directory layout.
    assert.deepEqual(requests.filter(([method]) => method === 'HEAD').map(([, p]) => p), ['guide.html', 'guide/index.html'])
    assert.deepEqual(activity.slice(0, 2).map(e => e.phase), ['home', 'index'])
    assert.deepEqual(activity.filter(e => e.phase === 'paths').map(e => e.resource), ['guide.html','guide/index.html'])
    assert.deepEqual(activity.filter(e => e.phase === 'page').map(e => e.ready), [0, 1, 2])
    assert.deepEqual(activity.find(e => e.phase === 'asset'), { phase: 'asset', resource: '_images/diagram.svg', ready: 0, total: 3 })
    assert.deepEqual(activity.at(-1), { phase: 'navigation', ready: 3, total: 3 })
    const snapshot = id => {
      const pages = db.listSitePages(id)
      return pages.map(p => {
        let html = fs.readFileSync(path.join(temp, db.getDocument(p.id).filePath), 'utf8').replaceAll(id, 'SITE')
        for (const target of pages) html = html.replaceAll(target.id, target.path)
        return [p.path, html, db.getChunks(p.id).map(c => c.content)]
      })
    }
    const before = snapshot(remoteId), [home, guidePage, api] = db.listSitePages(remoteId)
    assert.deepEqual(before, snapshot(localId)); assert.deepEqual(before.map(p => p[0]), ['index.html','guide/index.html','api.html'])
    assert.match(before[0][1], /guide\/index\.html#site-anchor-api.connect/)
    const roots = db.siteNavChildren(remoteId, null)
    assert.deepEqual(roots.map(n => [n.title,n.docId,n.children]), [['首页',home.id,false],['Build & Install',guidePage.id,true],['Reference',null,true]])
    const [section] = db.siteNavChildren(remoteId, roots[1].key)
    const [binaries] = db.siteNavChildren(remoteId, section.key)
    const [release] = db.siteNavChildren(remoteId, binaries.key)
    const [alias] = db.siteNavChildren(remoteId, roots[2].key)
    assert.deepEqual([section.docId,section.fragment,binaries.docId,release.fragment], [guidePage.id,'settings',api.id,'release'])
    assert.equal(alias.docId,api.id); assert.notEqual(alias.key,binaries.key)
    assert.deepEqual(db.siteNavTrail(remoteId, api.id, 'release'), [roots[1].key,section.key,binaries.key,release.key])
    const oldTree = db.siteNavEntries(remoteId)
    assert.deepEqual(oldTree, db.siteNavEntries(localId))
    const neighbors = db.siteNeighbors(guidePage.id)
    assert.equal(neighbors.previous.id, home.id); assert.equal(neighbors.next.id, api.id)
    await resyncSphinxSite(remoteId, temp, db); assert.ok(conditional > 0); assert.equal(db.siteSnapshot(remoteId).revision, 0)
    // Only the menu label changes; stored article, page IDs, reading order and chunks must not.
    const chunksBefore = db.getChunks(home.id)
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('Other options', 'More install options'))
    await resyncSphinxSite(remoteId, temp, db)
    assert.equal(db.siteSnapshot(remoteId).revision, 1); assert.deepEqual(db.getChunks(home.id), chunksBefore)
    assert.deepEqual(snapshot(remoteId), before); assert.equal(db.siteNavChildren(remoteId, roots[1].key)[0].title,'More install options')
    assert.deepEqual(db.siteNeighbors(guidePage.id),neighbors)
    const publishedTree = db.siteNavEntries(remoteId)
    fs.writeFileSync(index, fs.readFileSync(index,'utf8').replace('More install options', 'New group'))
    fs.appendFileSync(path.join(source, '_images/diagram.svg'), ' ')
    await assert.rejects(resyncSphinxSite(remoteId, temp, db, { onPrepared() { fail = 'api.html' } }), /503/)
    assert.deepEqual(db.siteNavEntries(remoteId),publishedTree); assert.deepEqual(snapshot(remoteId), before)
    assert.equal(db.siteSnapshot(remoteId).revision, 1)
    fail = null
    const cancel = new AbortController()
    await assert.rejects(resyncSphinxSite(remoteId,temp,db,{ signal:cancel.signal, onPrepared() { cancel.abort() } }), /abort|取消/i)
    assert.deepEqual(db.siteNavEntries(remoteId),publishedTree)
    await resyncSphinxSite(remoteId, temp, db); assert.equal(db.siteSnapshot(remoteId).revision, 2)
    assert.equal(db.siteNavChildren(remoteId, roots[1].key)[0].title,'New group')
    assert.notEqual(snapshot(remoteId)[0][1], before[0][1]); assert.ok(requests.some(([method,p]) => method === 'GET' && p === '_images/diagram.svg'))
  } finally { db?.close(); await server.close(); fs.rmSync(temp, { recursive: true, force: true }) }
})

test('Docsite: cancel URL import before reservation or after publishing removes the partial archive', { timeout: 10000 }, async () => {
  const vite = await createServer({ configFile:false, optimizeDeps:{noDiscovery:true}, server:{middlewareMode:true,hmr:false,watch:null} })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-cancel-import-'))
  const files = path.join(root, 'files'); fs.mkdirSync(files)
  const { Worker } = await import('node:worker_threads')
  const { transferableAbortController } = await import('node:util')
  const http = (await import('node:http')).default
  const sockets = new Set(), proxy = http.createServer()
  let holdGuide = false
  const origin = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://fixture').pathname
    if (holdGuide && req.method === 'GET' && pathname === '/guide/index.html') return
    const file = path.join('tests/fixtures/sphinx', pathname)
    if (!fs.existsSync(file)) res.writeHead(404).end()
    else res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file))
  })
  proxy.on('connect', (_req, socket) => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket))
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); origin.emit('connection', socket)
  })
  const dbPath = path.join(root, 'library.db')
  let db, worker
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    db = new LibraryDatabase(dbPath, root)
    const { build } = await import('esbuild')
    const { outputFiles } = await build({ entryPoints:['src/main/sites/importWorker.ts'], bundle:true, packages:'external', platform:'node', format:'cjs', write:false })
    await new Promise(ok => proxy.listen(0, '127.0.0.1', ok))
    async function run(cancelAt) {
      holdGuide = cancelAt === 'published' // Simulate an outstanding read after the homepage was published.
      const ctrl = transferableAbortController()
      worker = new Worker(outputFiles[0].text, { eval:true, workerData:{ url:'http://93.184.215.14/', archiveRoot:root, dbPath, signal:ctrl.signal }, transferList:[ctrl.signal] })
      return new Promise((ok, fail) => {
        worker.on('error', fail); worker.on('exit', code => { if (code) fail(Error(`worker exit ${code}`)) })
        worker.on('message', msg => {
          if (msg.resolveProxy) {
            const page = new URL(msg.resolveProxy).pathname
            if (cancelAt === 'paths' && page === '/guide.html') { ctrl.abort(Error('cancel')); return }
            worker.postMessage({ route:`PROXY 127.0.0.1:${proxy.address().port}` })
          } else if (cancelAt === 'published' && msg.progress?.readyCount === 1) ctrl.abort(Error('cancel'))
          else if (msg.cancelled) ok(null)
          else if (msg.id) ok(msg.id)
          else if (msg.error) fail(Error(msg.error))
        })
      })
    }
    for (const phase of ['paths', 'published']) {
      assert.equal(await run(phase), null)
      assert.deepEqual(db.listDocSites(), [])
      assert.deepEqual(fs.readdirSync(files), []) // no page HTML, images or temp files
    }
    const id = await run() // adding again starts clean
    assert.equal(db.listDocSites(id)[0].readyCount, 2)
    assert.equal(await run('paths'), null) // cancelling a duplicate must not erase the original
    assert.equal(db.listDocSites(id)[0].readyCount, 2)
  } finally {
    await worker?.terminate(); for (const socket of sockets) socket.destroy()
    await new Promise(ok => proxy.close(ok)); db?.close(); await vite.close(); fs.rmSync(root, {recursive:true, force:true})
  }
})

test('Docsite: URL import overlaps pages and shared images, drains failures and resumes in order', { timeout: 8000 }, async () => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-window-'))
  fs.mkdirSync(path.join(root, 'files'))
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importSphinxSite } = await vite.ssrLoadModule('/src/main/sites/sphinxSite.ts')
    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const source = httpSiteSource('https://docs.example/v1/'), calls = []
    let fail = true, active = 0, peak = 0
    let signalOverlap
    const overlap = new Promise(resolve => { signalOverlap = resolve })
    source.read = async name => {
      calls.push(name)
      active++; peak = Math.max(peak, active)
      try {
        const bytes = name === 'searchindex.js' ? 'Search.setIndex({"docnames":["index","a","b"]})'
          : name === 'index.html' ? '<script src="documentation_options.js"></script><main><a href="a.html">A</a><a href="b.html">B</a></main>'
          : name.endsWith('.png') ? 'image' : `<main><h1>${name}</h1><img src="shared.png"><img src="other.png"></main>`
        if (name === 'a.html' && fail) {
          await overlap // b is already fetching images, but cannot be published ahead of a
          throw Error('broken page a')
        }
        if (name === 'other.png') signalOverlap()
        if (name.endsWith('.png')) await new Promise(r => setImmediate(r))
        return { bytes: Buffer.from(bytes), stamp: 'v1' }
      } finally { active-- }
    }
    await assert.rejects(importSphinxSite(source, root, db), /broken page a/)
    const [site] = db.listDocSites()
    assert.deepEqual(db.listSitePages(site.id).map(p => p.ready), [true, false, false])
    assert.equal(active, 0)
    fail = false; calls.length = 0; peak = 0
    assert.equal(await importSphinxSite(source, root, db), site.id)
    assert.equal(db.listDocSites()[0].readyCount, 3)
    assert.equal(peak, 2, 'both unique image reads may run together')
    for (const image of ['shared.png','other.png']) assert.equal(calls.filter(p => p === image).length, 1)
  } finally { db?.close(); await vite.close(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('Docsite: explicitly selected LAN origins, redirects and proxied DNS stay scoped', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  try {
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { createSiteConnection } = await vite.ssrLoadModule('/src/main/sites/siteConnection.ts')
    const http = (await import('node:http')).default, https = (await import('node:https')).default
    const dns = (await import('node:dns')).default, { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
    const routes = [], calls = []; let location
    t.mock.method(http, 'request', (url, opts, cb) => {
      calls.push(url.href); assert.equal(opts.headers.host, url.host)
      const req = new EventEmitter(); req.end = () => cb(Object.assign(Readable.from([Buffer.from('page')]), location ? { statusCode:302, headers:{ location } } : { statusCode:200, headers:{} })); return req
    })
    const direct = async u => { routes.push(u); return 'DIRECT' }
    for (const origin of ['http://192.168.5.10:8080/', 'http://10.0.2.7/', 'http://172.31.2.4/', 'http://[fd00::4]/']) {
      const src = httpSiteSource(origin + 'docs/', direct)
      assert.equal((await src.read('index.html')).bytes.toString(), 'page')
      assert.equal(src.resolve('index.html', 'http://192.168.99.8/image.png'), null)
    }
    location = 'http://192.168.5.10:9000/other'; const src = httpSiteSource('http://192.168.5.10:8080/docs/', direct)
    await assert.rejects(src.read('index.html'), /范围/); assert.equal(calls.length, 5); assert.deepEqual(calls,routes)
    for (const addr of ['169.254.169.254','127.0.0.1','[::1]','198.18.0.2']) await assert.rejects(httpSiteSource(`http://${addr}/`, direct).read('index.html'), /公网|局域网/)
    let answer = '10.0.0.3', resolved = 0
    t.mock.method(dns.promises, 'lookup', async () => [{ address:answer, family:4 }])
    t.mock.method(https, 'get', (url, opts, cb) => {
      resolved++; assert.equal(new URL(url).hostname,'8.8.8.8'); assert.equal(opts.servername,'dns.google'); assert.equal(opts.headers.host,'dns.google')
      const res = Object.assign(Readable.from([JSON.stringify({ Status:0, Answer:[{ type:1, data:'93.184.215.14' }] })]), { statusCode:200 }); cb(res); return new EventEmitter()
    })
    const url = new URL('https://docs.example/v1/index.html'), connect = createSiteConnection(url, async ()=>'PROXY 127.0.0.1:7897')
    await assert.rejects(connect(url, AbortSignal.timeout(1000)), /公网|局域网/); assert.equal(resolved,0)
    answer = '198.18.1.15'; const opt = await connect(url, AbortSignal.timeout(1000))
    assert.equal(opt.hostname, '93.184.215.14'); assert.equal(opt.servername, url.hostname)
    assert.equal((await connect(new URL('image.png',url),AbortSignal.timeout(1000))).hostname,opt.hostname); assert.equal(resolved,1)
  } finally { await vite.close() }
})


test('Docsite: serial page reads reuse a proxy tunnel across HEAD, GET and 304', async () => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const http = (await import('node:http')).default
  const proxy = http.createServer(), origin = http.createServer((req, res) => {
    res.setHeader('etag', '"v1"')
    res.setHeader('Content-Length', '4')
    if (req.headers['if-none-match'] === '"v1"') res.writeHead(304)
    res.end(req.method === 'HEAD' || res.statusCode === 304 ? undefined : 'page')
  })
  const tunnels = new Set(), routes = []
  let connects = 0
  // Serve the origin through the accepted test tunnel without external DNS or network.
  proxy.on('connect', (req, socket) => {
    assert.equal(req.url, '93.184.215.14:80')
    connects++; tunnels.add(socket)
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    origin.emit('connection', socket)
  })
  try {
    await new Promise(ok => proxy.listen(0, '127.0.0.1', ok))
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const source = httpSiteSource('http://93.184.215.14/docs/', async url => {
      routes.push(new URL(url).pathname)
      return `PROXY 127.0.0.1:${proxy.address().port}`
    })
    assert.ok(await source.exists('a.html'))
    const a = await source.read('a.html')
    assert.equal((await source.read('a.html', a.stamp)).bytes, undefined)
    assert.equal((await source.read('b.html')).bytes.toString(), 'page')
    assert.deepEqual(routes, ['/docs/a.html','/docs/a.html','/docs/a.html','/docs/b.html'])
    assert.equal(connects, 1)
  } finally {
    for (const socket of tunnels) socket.destroy()
    await new Promise(ok => proxy.close(ok)); await vite.close()
  }
})

test('Docsite: chooses the complete Sphinx tree and drops empty captions, without merging sidebars', async () => {
  const vite = await createServer({ configFile:false, optimizeDeps:{noDiscovery:true}, server:{middlewareMode:true, hmr:false, watch:null} })
  try {
    const {parseHTML} = await import('linkedom')
    const {indexNavigation} = await vite.ssrLoadModule('/src/main/sites/siteNavigation.ts')
    const {httpSiteSource} = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const menu = fs.readFileSync(new URL('./fixtures/site-nav/menu.html', import.meta.url),'utf8')
    const parse = html => indexNavigation(parseHTML(html).document,httpSiteSource('https://docs.example/v1/'),'index.html',new Set(['index.html','api.html','guide/index.html']))
    const sidebar = parse(`<aside>${menu}</aside><main>Article</main>`)
    const summary = '<nav><ul><li class="toctree-l1"><a href="api.html">API</a></li></ul></nav>'
    assert.equal(sidebar.filter(n => n.title === 'Release status').length,1)
    assert.deepEqual(parse(`${summary}<main>${menu}</main>`),sidebar)
    assert.deepEqual(parse(`<aside>${menu}</aside><main>${menu}</main>`),sidebar)
    const flat = parse('<main><p class="caption">External</p><ul><li class="toctree-l1"><a href="https://outside.example/">External</a></li></ul></main>')
    assert.ok(flat.every(n => n.title === null && n.path)); assert.equal(flat.length,3)
  } finally { await vite.close() }
})

test('Docsite: external badges are local images; resync repairs old snapshots and retries missing badges atomically', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-badges-')), source = path.join(root, 'source')
  const database = path.join(root, 'library.db'), badge = 'https://badges.example/badge/ROS%202-rolling-blue', ci = 'https://ci.example/workflow/badge.svg?branch=rolling'
  const svg = title => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="90" height="20"><title>${title}</title></svg>`)
  const { parseHTML } = await import('linkedom'), https = (await import('node:https')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const calls = [], routes = []; let down = ci
  t.mock.method(https, 'request', (url, opts, respond) => {
    calls.push(url.href)
    const request = new EventEmitter(); request.end = () => {
      const headers = { 'content-type': 'image/svg+xml; charset=utf-8', etag: '"v1"' }
      const status = url.href === down ? 503 : opts.headers['If-None-Match'] === headers.etag ? 304 : 200
      respond(Object.assign(Readable.from(status === 200 ? [svg(url.pathname)] : []), { headers, statusCode: status }))
    }; return request
  })
  const resolveProxy = async url => { routes.push(url); return 'DIRECT' }
  fs.cpSync(new URL('./fixtures/sphinx', import.meta.url), source, { recursive: true }); fs.mkdirSync(path.join(root, 'files'))
  const guide = path.join(source, 'guide/index.html')
  fs.writeFileSync(guide, fs.readFileSync(guide, 'utf8').replace('</main>', `<p><a href="https://docs.example/ros"><img src="${badge}" alt="ROS 2"></a><img src="${badge}#same" alt="duplicate"><a href="https://ci.example/status"><img src="${ci}" alt="rolling CI"></a></p></main>`))
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { localSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importSphinxSite, resyncSphinxSite } = await vite.ssrLoadModule('/src/main/sites/sphinxSite.ts')
    db = new LibraryDatabase(database, root)
    const oldSource = await localSiteSource(source); oldSource.externalImages.resolve = () => null
    const id = await importSphinxSite(oldSource, root, db), page = db.listSitePages(id).find(p => p.path === 'guide/index.html')
    const read = () => parseHTML(fs.readFileSync(path.join(root, db.getDocument(page.id).filePath), 'utf8')).document
    // A pre-fix page has a current source stamp, but no recorded external image dependencies or policy marker.
    const raw = new DatabaseSync(database); raw.prepare("UPDATE documents SET site_inputs = json_remove(site_inputs, '$.imagesComplete') WHERE id = ?").run(page.id); raw.close()
    const sync = () => resyncSphinxSite(id, root, db, { resolveProxy })
    await sync(); assert.deepEqual(calls, [badge, ci]); assert.deepEqual(routes, calls)
    const links = read(), imgs = [...links.querySelectorAll('img')]; assert.equal(imgs.length, 2)
    assert.equal(imgs[0].parentElement.getAttribute('href'), 'https://docs.example/ros'); assert.equal(imgs[1].getAttribute('src'), imgs[0].getAttribute('src'))
    const stored = imgs[0].getAttribute('src'); assert.match(stored, /^moonbeam-asset:\/\/files\/site-[\w-]+-assets\/[\da-f]{64}\.svg$/)
    assert.deepEqual(fs.readFileSync(path.join(root, stored.slice('moonbeam-asset://'.length))), svg(new URL(badge).pathname))
    assert.equal(links.querySelector('a[href="https://ci.example/status"]').textContent, 'rolling CI')
    await sync(); assert.equal(db.siteSnapshot(id).revision, 1, 'an unchanged fallback must not churn the revision')
    down = null; await sync(); assert.equal(read().querySelectorAll('img').length, 3); assert.equal(db.siteSnapshot(id).revision, 2)
    const good = db.siteSnapshot(id), original = db.getDocument(page.id).filePath
    down = badge; fs.appendFileSync(guide, '<!-- edited -->'); await assert.rejects(sync(), /外部图片.*503/)
    assert.deepEqual(db.siteSnapshot(id), good); assert.ok(fs.existsSync(path.join(root, original))); assert.equal(read().querySelectorAll('img').length, 3)
  } finally { db?.close(); await vite.close(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('Docsite: only image reads can leave the site, and every redirect and image response is checked', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const https = (await import('node:https')).default, { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const cdn = 'https://badges.example/', ok = 'https://static.example/rolling', calls = []
  let redirect = ok, headers = { 'content-type': 'image/svg+xml' }, body = '<svg xmlns="http://www.w3.org/2000/svg"/>'
  t.mock.method(https, 'request', (url, opts, respond) => {
    calls.push(url.href); const request = new EventEmitter(); request.end = () => {
      const redirecting = url.pathname.endsWith('/redirect'); respond(Object.assign(Readable.from([Buffer.from(body)]), {
        statusCode: redirecting ? 302 : 200, headers: redirecting ? { location: redirect } : headers
      }))
    }; return request
  })
  try {
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const source = httpSiteSource('https://docs.example/v1/'), images = source.externalImages
    assert.equal(source.resolve('index.html', cdn), null); assert.equal(images.resolve('../v2/logo.png'), null)
    assert.equal((await images.read(cdn + 'redirect')).imageExt, '.svg'); assert.deepEqual(calls.splice(0), [cdn + 'redirect', ok])
    for (redirect of ['http://badges.example/image', 'https://10.0.0.1/i', 'https://docs.example/outside', 'https://user@badges.example/img', 'https://badges.example:8000/img']) {
      await assert.rejects(images.read(cdn + 'redirect'), /范围|公网/); assert.deepEqual(calls.splice(0), [cdn + 'redirect'])
    }
    redirect = cdn; await assert.rejects(source.read('redirect'), /范围/); assert.deepEqual(calls.splice(0), ['https://docs.example/v1/redirect'])
    headers = { 'content-type': 'text/html' }; await assert.rejects(images.read(ok), /不是图片/)
    headers = { 'content-type': 'image/svg+xml' }; body = '<html>not a badge</html>'; await assert.rejects(images.read(ok), /图片内容/)
    headers['content-length'] = String(8 * 1024 * 1024 + 1); await assert.rejects(images.read(ok), /过大/)
  } finally { await vite.close() }
})

test('Docsite shelf: personal metadata survives resync and restart; deletion removes just this offline volume', async () => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-shelf-')), archive = path.join(temp,'library'), source = path.join(temp,'source')
  fs.cpSync(new URL('./fixtures/sphinx',import.meta.url), source, {recursive:true})
  fs.mkdirSync(path.join(archive,'files'), {recursive:true}); fs.mkdirSync(path.join(archive,'captures'))
  const database = path.join(archive,'library.db'); let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { localSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importSphinxSite, resyncSphinxSite } = await vite.ssrLoadModule('/src/main/sites/sphinxSite.ts')
    db = new LibraryDatabase(database,archive)
    const id = await importSphinxSite(await localSiteSource(source),archive,db), [home,guide] = db.listSitePages(id)
    const site = () => db.listDocSites(id)[0]
    assert.equal(site().openPageId,home.id); assert.equal(site().lastOpenedAt,null)
    db.markDocumentOpened(guide.id); db.updateScrollPos(guide.id,200,undefined,100)
    db.renameDocument(id,' 我的导航手册 ','site'); db.setDocumentFavorite(id,true,'site')
    const png = new Uint8Array([1,2,3]); let cover = db.setDocumentCover(id,png,'site')
    db.resetDocumentCover(id,'site'); assert.equal(db.readDocumentCover(id,cover,'site'),null)
    cover = db.setDocumentCover(id,png,'site')
    const index = path.join(source,'index.html'); fs.writeFileSync(index,fs.readFileSync(index,'utf8').replace('<title>离线手册','<title>新版本官方手册'))
    await resyncSphinxSite(id,archive,db); db.close(); db = new LibraryDatabase(database,archive)
    assert.equal(db.siteSnapshot(id).title,'新版本官方手册'); assert.equal(site().title,'我的导航手册'); assert.equal(site().isFavorite,true)
    assert.equal(site().coverId,cover); assert.deepEqual(db.readDocumentCover(id,cover,'site'),png)
    assert.equal(site().openPageId,guide.id); assert.equal(site().readPages,1); assert.equal(site().lastOpenedAt,db.getDocument(guide.id).lastOpenedAt)
    const other = db.insertDocument({id:'other',title:'保留',format:'md',filePath:'files/other.md',fileHash:'other'}); fs.writeFileSync(path.join(archive,other.filePath),'keep')
    for (const img of ['shared','private']) fs.writeFileSync(path.join(archive,`captures/${img}.png`),img)
    db.createNote({docId:other.id,imagePath:'captures/shared.png',contentMd:'保留'}); db.createNote({docId:guide.id,imagePath:'captures/shared.png',contentMd:'站内笔记'})
    db.addChatMessage({sessionId:db.createChatSession(home.id).id,role:'user',content:'q',imagePath:'captures/private.png'})
    fs.unlinkSync(path.join(source,'guide/index.html')); fs.writeFileSync(path.join(source,'searchindex.js'),'Search.setIndex({"docnames":["index"]})')
    await resyncSphinxSite(id,archive,db); assert.equal(site().openPageId,home.id); assert.equal(db.getDocument(guide.id).sourceRemoved,true)
    assert.deepEqual({...db.getSiteDeleteSummary(id)}, {pages:2,notes:1,sessions:1})
    const stored = db.siteSnapshot(id).pages.map(p=>p.filePath); db.deleteSite(id)
    assert.deepEqual(db.listDocSites(),[]); assert.deepEqual(db.listNotes(guide.id),[]); assert.equal(db.getChunks(home.id).length,0)
    assert.equal(db.readDocumentCover(id,cover,'site'),null); assert.equal(db.getDocument(guide.id),null)
    for (const rel of [...stored,`files/site-${id}-assets`,'captures/private.png']) assert.equal(fs.existsSync(path.join(archive,rel)),false,rel)
    for (const rel of ['files/other.md','captures/shared.png']) assert.ok(fs.existsSync(path.join(archive,rel)),rel)
    assert.ok(fs.existsSync(index)); assert.equal(db.listNotes(other.id).length,1)
  } finally { db?.close(); await vite.close(); fs.rmSync(temp,{recursive:true,force:true}) }
})
