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
    const site = { id: 'opened', title: 'Guide', format: 'html', lastOpenedAt: 1, pageCount: 4, readyCount: 4, readPages: 1, openPageTitle: '快速上手' }
    const { document } = parseHTML(renderToStaticMarkup(createElement(Bookshelf, {
      view: 'all', docs: [], filters: { format: 'all', sort: 'recent' }, syncingSites: new Set(),
      sites: [site, { ...site, id: 'unread', title: 'Reference', lastOpenedAt: null, readPages: 0, openPageTitle: null }]
    })))
    assert.deepEqual([...document.querySelectorAll('.book-card-format')].map(el => el.textContent.trim()), ['DocSite', 'DocSite'])
    assert.deepEqual([...document.querySelectorAll('.book-card-progress')].map(el => el.textContent), ['已阅读 25%', '已阅读 0%'])
    assert.equal(document.querySelector('.shelf-continue-meta').textContent, 'DocSite·已读 1/4 页·上次：快速上手')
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
  assert.match(pdfReaderSrc, /captureAnchor:\s*\{[\s\S]*?element:\s*shell[\s\S]*?normalized:\s*true/)
  assert.ok(flowReaderSrc.includes('flowCaptureBox') && flowReaderSrc.includes('flow-active-capture'))
  assert.match(flowReaderSrc, /captureAnchor:\s*\{\s*element:\s*stage,\s*rect:\s*flowCaptureBox\s*\}/)
  const selectionPopoverSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SelectionPopover.tsx'), 'utf8')
  assert.ok(selectionPopoverSrc.includes('getVisibleCaptureRect') && selectionPopoverSrc.includes('stage.addEventListener(\'scroll\''))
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

  const afterPackSrc = fs.readFileSync(path.resolve('scripts/after-pack.mjs'), 'utf8')
  for (const token of [
    "context.electronPlatformName === 'darwin'",
    'codesign',
    "'--force'",
    "'--deep'",
    "'--sign'",
    "'-'",
    "'--verify'",
    '--entitlements',
    'entitlements.mac.plist'
  ]) {
    assert.ok(afterPackSrc.includes(token), `scripts/after-pack.mjs missing ad-hoc signing token: ${token}`)
  }

  const buildWorkflow = fs.readFileSync(path.resolve('.github/workflows/build.yml'), 'utf8')
  assert.ok(
    buildWorkflow.includes('codesign --verify --deep --strict'),
    '.github/workflows/build.yml should verify macOS signatures with codesign --verify --deep --strict'
  )

  const pngSize = (file) => {
    const buf = fs.readFileSync(path.resolve(file))
    assert.equal(buf.subarray(1, 4).toString('ascii'), 'PNG', `${file} must be a PNG`)
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `${file} must have an IHDR chunk`)
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  }
  assert.deepEqual(pngSize('resources/dmg-background.png'), { width: 640, height: 420 })
  assert.deepEqual(pngSize('resources/dmg-background@2x.png'), { width: 1280, height: 840 })

  for (const token of ['background: resources/dmg-background.png', 'iconSize: 80', 'width: 640', 'height: 420']) {
    assert.ok(builderYml.includes(token), `electron-builder.yml missing dmg token: ${token}`)
  }
  assert.ok(
    buildWorkflow.includes('! grep -a -q "bybiplist"'),
    '.github/workflows/build.yml should assert macOS DMG .DS_Store contains no bybiplist1.0 corruption'
  )
  const ebVer = String(pkgJson.devDependencies?.['electron-builder'] ?? '').replace(/^[~^]/, '')
  const [ebMajor, ebMinor] = ebVer.split('.').map((n) => Number.parseInt(n, 10))
  assert.ok(
    ebMajor > 26 || (ebMajor === 26 && ebMinor >= 5),
    `electron-builder must be >= 26.5.0 for macOS 26.2+ DMG background support (found ${ebVer})`
  )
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
  assert.deepEqual(packageNames('android', '1.2.3', sha), [
    'MoonBeam-1.2.3-android-0123456789ab.apk'
  ])
  assert.deepEqual(packageNames('android', '1.2.3'), ['MoonBeam-1.2.3-android.apk'])
  assert.throws(() => packageNames('linux-arm64', '1.2.3'), /Unknown package target/)
})

test('Release validation rejects a mismatched tag and missing or unexpected installers', async () => {
  const { packageNames, verifyReleasePackages } = await import('../scripts/ci-packages.mjs')
  const version = '1.2.3'
  const names = ['windows-x64', 'macos-arm64', 'macos-x64', 'linux-amd64', 'android']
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
  const assets = ['windows-x64', 'macos-arm64', 'macos-x64', 'linux-amd64', 'android']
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
    const installers = ['windows-x64', 'macos-arm64', 'macos-x64', 'linux-amd64', 'android']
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
      ['darwin', 'x64', 'macos-x64.dmg'], ['linux', 'x64', 'linux-amd64.deb'],
      ['android', 'arm64', 'android.apk']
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
  const { validatePluginManifest, getPluginClassification } = await importTypeScript('../src/shared/plugins.ts')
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
  assert.equal(validatePluginManifest({ ...exampleManifest, cover: '../cover.webp' }).ok, false)
  assert.equal(validatePluginManifest({ ...exampleManifest, cover: 'cover.svg' }).ok, false)
  assert.deepEqual(getPluginClassification({ tags: ['小游戏'], isDesktopOnly: true }), {
    categories: ['entertainment'], platforms: ['windows', 'macos', 'linux']
  })
  assert.deepEqual(getPluginClassification({ categories: ['appearance'], platforms: ['android'], tags: ['小游戏'] }), {
    categories: ['appearance'], platforms: ['android']
  })
  assert.deepEqual(getPluginClassification({ tags: ['跨端通用'] }).platforms, [])

  assert.ok(fs.existsSync(path.resolve('docs/plugins/SDK_REFERENCE.md')))
  assert.ok(fs.existsSync(path.resolve('docs/plugins/TUTORIAL.md')))
  assert.ok(fs.existsSync(path.resolve('docs/plugins/registry.json')))

  const tempPluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-plugins-'))
  try {
    const { PluginManager } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    let safeMode = false
    let pluginRegistryUrl = ''
    const mockSettings = { getPublicSettings: () => ({ pluginSafeMode: safeMode, pluginRegistryUrl }) }
    const mockLlm = { streamChat: async () => {} }
    const manager = new PluginManager(tempPluginsDir, mockSettings, mockLlm)

    const installed = manager.installFromLocalDir(path.resolve('examples/reading-companion-plugin'), 'local')
    assert.equal(installed.manifest.id, 'moonbeam-reading-companion')
    assert.equal(manager.listInstalled().length, 1)
    assert.equal(installed.manifest.cover, 'cover.webp')
    assert.match(await manager.readPluginCover(installed.manifest.id, false), /^data:image\/webp;base64,/)
    assert.match(await manager.readPluginCover(installed.manifest.id, true), /^data:image\/webp;base64,/)
    assert.equal(await manager.readPluginCover('missing-plugin', true), null)

    pluginRegistryUrl = 'https://registry.example.test/plugins.json'
    const manifestUrl = 'https://raw.githubusercontent.com/author/plugin/main/manifest.json'
    const catalogPlugin = { ...exampleManifest, id: 'catalog-fixture', manifestUrl }
    const catalog = await manager.fetchMarketplaceIndex(async (url) => {
      if (url === pluginRegistryUrl) {
        const { categories, platforms, cover, ...legacyEntry } = catalogPlugin
        return Response.json({ plugins: [legacyEntry] })
      }
      assert.equal(url, manifestUrl)
      return Response.json({ ...catalogPlugin, categories: ['appearance'], platforms: ['android'] })
    })
    assert.deepEqual(getPluginClassification(catalog.entries[0]), { categories: ['appearance'], platforms: ['android'] })
    const webp = fs.readFileSync(path.resolve('examples/reading-companion-plugin/cover.webp'))
    const fetchedCover = await manager.readPluginCover(catalogPlugin.id, true, async (url, init) => {
      assert.equal(url, 'https://raw.githubusercontent.com/author/plugin/main/cover.webp')
      assert.equal(init.redirect, 'error')
      return new Response(webp)
    })
    assert.equal(fetchedCover, `data:image/webp;base64,${webp.toString('base64')}`)
    pluginRegistryUrl = ''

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
    const pluginDialogSrc = fs.readFileSync(path.resolve('src/renderer/src/components/PluginDialog.tsx'), 'utf8')
    assert.ok(marketModalSrc.includes('PAGE_SIZE') && marketModalSrc.includes('PluginDialog'))
    assert.ok(settingsSrc.includes('<PluginDialog') && pluginDialogSrc.includes('showModal()'))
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

    // 6. Regression fixes (#1-#5): ./ asset paths, setEnabled coverUrl & order preservation,
    //    transient cover failure retry, bundledExampleId undefined guard, deferred save & uninstall reset
    {
      const { validatePluginManifest } = await importTypeScript('../src/shared/plugins.ts')
      const dotPrefixed = validatePluginManifest({
        id: 'dot-asset-plugin',
        name: 'Dot Asset Plugin',
        version: '1.0.0',
        description: 'desc',
        author: 'author',
        main: './main.js',
        styles: './styles.css',
        cover: './cover.webp',
        permissions: ['ui:popover']
      })
      assert.equal(dotPrefixed.ok, true)
      if (dotPrefixed.ok) {
        assert.equal(dotPrefixed.manifest.main, 'main.js')
        assert.equal(dotPrefixed.manifest.styles, 'styles.css')
        assert.equal(dotPrefixed.manifest.cover, 'cover.webp')
      }
      assert.equal(validatePluginManifest({
        id: 'bad-dot-plugin',
        name: 'Bad',
        version: '1.0.0',
        description: 'desc',
        author: 'author',
        main: './',
        permissions: []
      }).ok, false)
      assert.equal(validatePluginManifest({
        id: 'bad-traversal-plugin',
        name: 'Bad',
        version: '1.0.0',
        description: 'desc',
        author: 'author',
        main: '../evil.js',
        permissions: []
      }).ok, false)

      const regManager = new PluginManager(
        path.join(tempPluginsDir, 'm-reg'),
        { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) },
        mockLlm
      )
      const coverUrlA = 'https://raw.githubusercontent.com/octo/plugin-a/main/cover.png'
      regManager.installFromZipBuffer(buildPluginZip('plugin-a', '1.0.0'), 'marketplace', {
        repo: 'octo/plugin-a',
        coverUrl: coverUrlA
      })
      await new Promise((r) => setTimeout(r, 15))
      regManager.installFromZipBuffer(buildPluginZip('plugin-b', '1.0.0'), 'marketplace', {
        repo: 'octo/plugin-b',
        coverUrl: 'https://raw.githubusercontent.com/octo/plugin-b/main/cover.png'
      })
      const beforeOrder = regManager.listInstalled().map((p) => p.manifest.id)
      const beforeAUpdatedAt = regManager.listInstalled().find((p) => p.manifest.id === 'plugin-a')?.updatedAt
      const afterToggle = regManager.setEnabled('plugin-a', false)
      assert.deepEqual(afterToggle.map((p) => p.manifest.id), beforeOrder, 'setEnabled must preserve list order')
      const toggledA = afterToggle.find((p) => p.manifest.id === 'plugin-a')
      assert.equal(toggledA?.coverUrl, coverUrlA, 'setEnabled must preserve coverUrl')
      assert.equal(toggledA?.updatedAt, beforeAUpdatedAt, 'setEnabled must not bump updatedAt')

      const validPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])
      let coverAttempts = 0
      const retryFetch = async () => {
        coverAttempts += 1
        return coverAttempts === 1
          ? new Response('unavailable', { status: 503 })
          : new Response(validPng, { status: 200 })
      }
      assert.equal(await regManager.readPluginCover('plugin-a', false, retryFetch), null)
      const retriedCover = await regManager.readPluginCover('plugin-a', false, retryFetch)
      assert.match(retriedCover ?? '', /^data:image\/png;base64,/)
      assert.equal(coverAttempts, 2)

      // undefined bundledExampleId must never short-circuit to a bundled example
      await assert.rejects(
        () => regManager.installFromMarketplace({
          id: 'non-bundled-plugin',
          name: 'Non Bundled',
          version: '1.0.0',
          description: '',
          author: 'octo',
          permissions: []
        }),
        /缺少有效的 zipUrl/
      )

      const settingsSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
      assert.ok(settingsSrc.includes('pluginEnabledDraft') && settingsSrc.includes('hasPluginToggleChanges'))
      const marketSrc = fs.readFileSync(path.resolve('src/renderer/src/components/PluginMarketplaceModal.tsx'), 'utf8')
      assert.ok(marketSrc.includes('setConfirmUninstallId(null)') && marketSrc.includes('[clampedPage, open]'))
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
    const { importDocSite } = await server.ssrLoadModule('/src/main/sites/docSite.ts')
    const { localSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(database, archive)
    // Exercise a failed initial import, followed by a successful retry with the same page IDs.
    const img = path.join(source, '_images/diagram.svg')
    fs.renameSync(img, img + '.saved')
    await assert.rejects(importDocSite(await localSiteSource(source), archive, db), /diagram\.svg/)
    const [pending] = db.listDocSites()
    const reserved = db.listSitePages(pending.id).map(page => page.id)
    assert.equal(pending.readyCount, 0)
    fs.renameSync(img + '.saved', img)
    const id = await importDocSite(await localSiteSource(source), archive, db)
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
    const { importDocSite, resyncDocSite } = await server.ssrLoadModule('/src/main/sites/docSite.ts')
    const { localSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(database, archive)
    reader = new LibraryDatabase(database, archive)
    const id = await importDocSite(await localSiteSource(root), archive, db)
    const [a, b] = reader.listSitePages(id)
    const html = page => fs.readFileSync(path.join(archive, reader.getDocument(page.id).filePath), 'utf8')
    const assets = text => /src="moonbeam-asset:\/\/(files\/[^\"]+)"/.exec(text)[1]
    const files = () => fs.readdirSync(path.join(archive, 'files'), { recursive: true }).filter(name => fs.statSync(path.join(archive, 'files', name)).isFile()).sort()
    const snapshot = () => ({ site: reader.listDocSites(), nav: reader.listSitePages(id), files: files(), a: html(a), b: html(b), chunks: [reader.getChunks(a.id), reader.getChunks(b.id)] })
    const old = snapshot(), oldImage = fs.readFileSync(path.join(archive, assets(old.a)))
    const sync = (options = {}) => resyncDocSite(id, archive, db, options)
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
    const { importDocSite } = await server.ssrLoadModule('/src/main/sites/docSite.ts')
    const { localSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { startSiteStage, recoverSiteStages } = await server.ssrLoadModule('/src/main/sites/siteStage.ts')
    const dbPath = path.join(root, 'library.db')
    db = new LibraryDatabase(dbPath, root)
    const id = await importDocSite(await localSiteSource(path.resolve('tests/fixtures/sphinx')), root, db)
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
    const { importDocSite, resyncDocSite } = await server.ssrLoadModule('/src/main/sites/docSite.ts')
    const { localSiteSource, httpSiteSource } = await server.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(path.join(temp, 'library.db'), temp)
    const remote = httpSiteSource('http://docs.example/v1/index.html#start')
    assert.equal(remote.root, 'http://docs.example/v1/')
    assert.equal(remote.resolve('index.html', '../v2/api.html'), null)
    assert.equal(remote.resolve('index.html', '/v1/guide/').relative, 'guide/index.html')
    await assert.rejects(remote.read('redirect'), /范围/)
    await assert.rejects(httpSiteSource('http://127.0.0.1/').read('index.html'), /公网/)
    const localId = await importDocSite(await localSiteSource(source), temp, db)
    const activity = []
    const remoteId = await importDocSite(remote, temp, db, undefined, event => activity.push(event))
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
    await resyncDocSite(remoteId, temp, db); assert.ok(conditional > 0); assert.equal(db.siteSnapshot(remoteId).revision, 0)
    // Only the menu label changes; stored article, page IDs, reading order and chunks must not.
    const chunksBefore = db.getChunks(home.id)
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('Other options', 'More install options'))
    await resyncDocSite(remoteId, temp, db)
    assert.equal(db.siteSnapshot(remoteId).revision, 1); assert.deepEqual(db.getChunks(home.id), chunksBefore)
    assert.deepEqual(snapshot(remoteId), before); assert.equal(db.siteNavChildren(remoteId, roots[1].key)[0].title,'More install options')
    assert.deepEqual(db.siteNeighbors(guidePage.id),neighbors)
    const publishedTree = db.siteNavEntries(remoteId)
    fs.writeFileSync(index, fs.readFileSync(index,'utf8').replace('More install options', 'New group'))
    fs.appendFileSync(path.join(source, '_images/diagram.svg'), ' ')
    await assert.rejects(resyncDocSite(remoteId, temp, db, { onPrepared() { fail = 'api.html' } }), /503/)
    assert.deepEqual(db.siteNavEntries(remoteId),publishedTree); assert.deepEqual(snapshot(remoteId), before)
    assert.equal(db.siteSnapshot(remoteId).revision, 1)
    fail = null
    const cancel = new AbortController()
    await assert.rejects(resyncDocSite(remoteId,temp,db,{ signal:cancel.signal, onPrepared() { cancel.abort() } }), /abort|取消/i)
    assert.deepEqual(db.siteNavEntries(remoteId),publishedTree)
    await resyncDocSite(remoteId, temp, db); assert.equal(db.siteSnapshot(remoteId).revision, 2)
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
    const { importDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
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
    await assert.rejects(importDocSite(source, root, db), /broken page a/)
    const [site] = db.listDocSites()
    assert.deepEqual(db.listSitePages(site.id).map(p => p.ready), [true, false, false])
    assert.equal(active, 0)
    fail = false; calls.length = 0; peak = 0
    assert.equal(await importDocSite(source, root, db), site.id)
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
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    db = new LibraryDatabase(database, root)
    const oldSource = await localSiteSource(source); oldSource.externalImages.resolve = () => null
    const id = await importDocSite(oldSource, root, db), page = db.listSitePages(id).find(p => p.path === 'guide/index.html')
    const read = () => parseHTML(fs.readFileSync(path.join(root, db.getDocument(page.id).filePath), 'utf8')).document
    // A pre-fix page has a current source stamp, but no recorded external image dependencies or policy marker.
    const raw = new DatabaseSync(database); raw.prepare("UPDATE documents SET site_inputs = json_remove(site_inputs, '$.imagesComplete') WHERE id = ?").run(page.id); raw.close()
    const sync = () => resyncDocSite(id, root, db, { resolveProxy })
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
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    db = new LibraryDatabase(database,archive)
    const id = await importDocSite(await localSiteSource(source),archive,db), [home,guide] = db.listSitePages(id)
    const site = () => db.listDocSites(id)[0]
    assert.equal(site().openPageId,home.id); assert.equal(site().lastOpenedAt,null)
    db.markDocumentOpened(guide.id); db.updateScrollPos(guide.id,200,undefined,100)
    db.renameDocument(id,' 我的导航手册 ','site'); db.setDocumentFavorite(id,true,'site')
    const png = new Uint8Array([1,2,3]); let cover = db.setDocumentCover(id,png,'site')
    db.resetDocumentCover(id,'site'); assert.equal(db.readDocumentCover(id,cover,'site'),null)
    cover = db.setDocumentCover(id,png,'site')
    const index = path.join(source,'index.html'); fs.writeFileSync(index,fs.readFileSync(index,'utf8').replace('<title>离线手册','<title>新版本官方手册'))
    await resyncDocSite(id,archive,db); db.close(); db = new LibraryDatabase(database,archive)
    assert.equal(db.siteSnapshot(id).title,'新版本官方手册'); assert.equal(site().title,'我的导航手册'); assert.equal(site().isFavorite,true)
    assert.equal(site().coverId,cover); assert.deepEqual(db.readDocumentCover(id,cover,'site'),png)
    assert.equal(site().openPageId,guide.id); assert.equal(site().readPages,1); assert.equal(site().lastOpenedAt,db.getDocument(guide.id).lastOpenedAt)
    const other = db.insertDocument({id:'other',title:'保留',format:'md',filePath:'files/other.md',fileHash:'other'}); fs.writeFileSync(path.join(archive,other.filePath),'keep')
    for (const img of ['shared','private']) fs.writeFileSync(path.join(archive,`captures/${img}.png`),img)
    db.createNote({docId:other.id,imagePath:'captures/shared.png',contentMd:'保留'}); db.createNote({docId:guide.id,imagePath:'captures/shared.png',contentMd:'站内笔记'})
    db.addChatMessage({sessionId:db.createChatSession(home.id).id,role:'user',content:'q',imagePath:'captures/private.png'})
    fs.unlinkSync(path.join(source,'guide/index.html')); fs.writeFileSync(path.join(source,'searchindex.js'),'Search.setIndex({"docnames":["index"]})')
    await resyncDocSite(id,archive,db); assert.equal(site().openPageId,home.id); assert.equal(db.getDocument(guide.id).sourceRemoved,true)
    assert.deepEqual({...db.getSiteDeleteSummary(id)}, {pages:2,notes:1,sessions:1})
    const stored = db.siteSnapshot(id).pages.map(p=>p.filePath); db.deleteSite(id)
    assert.deepEqual(db.listDocSites(),[]); assert.deepEqual(db.listNotes(guide.id),[]); assert.equal(db.getChunks(home.id).length,0)
    assert.equal(db.readDocumentCover(id,cover,'site'),null); assert.equal(db.getDocument(guide.id),null)
    for (const rel of [...stored,`files/site-${id}-assets`,'captures/private.png']) assert.equal(fs.existsSync(path.join(archive,rel)),false,rel)
    for (const rel of ['files/other.md','captures/shared.png']) assert.ok(fs.existsSync(path.join(archive,rel)),rel)
    assert.ok(fs.existsSync(index)); assert.equal(db.listNotes(other.id).length,1)
  } finally { db?.close(); await vite.close(); fs.rmSync(temp,{recursive:true,force:true}) }
})

test('Docsite: Docusaurus sitemap and page metadata isolate the same snapshot locally and over HTTP', async t => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-docusaurus-'))
  const build = path.join(temp, 'build'), mount = '/docs/latest/'
  fs.mkdirSync(path.join(build, 'api'), { recursive: true }); fs.mkdirSync(path.join(temp, 'files'))
  const base = 'https://example.com', canonical = base + mount
  const page = (title, locale = 'en', version = 'current') => `<html lang="${locale}"><head><title>${title}</title>
    <meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="${locale}">
    <meta name="docusaurus_tag" content="docs-default-${version}"><meta name="docusaurus_version" content="${version}">
    <link rel="canonical" href="${canonical}"></head><body><article><div class="theme-doc-markdown"><h1>${title}</h1>
    <p><a href="${mount}api/app#usage">API</a></p></div></article></body></html>`
  const files = { 'index.html': page('Docs'), 'api/app.html': page('App'), 'zh/index.html': page('中文', 'zh'), 'old.html': page('Old', 'en', 'v1') }
  const sitemap = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[canonical, canonical+'api/app', canonical+'zh/', canonical+'old', base+'/blog', base+'/zh'+mount, 'https://other.example/docs/latest/trap'].map(url => `<url><loc>${url}</loc></url>`).join('')}</urlset>`
  for (const [file, html] of Object.entries({ ...files, 'sitemap.xml': sitemap })) {
    fs.mkdirSync(path.dirname(path.join(build, file)), { recursive: true }); fs.writeFileSync(path.join(build, file), html)
  }
  const https = (await import('node:https')).default, { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const urls = []
  t.mock.method(https, 'request', (url, opts, respond) => {
    assert.equal(url.origin, 'https://www.example.com'); assert.equal(opts.method, 'GET'); urls.push(url.pathname)
    const relative = url.pathname.slice(mount.length), key = relative.endsWith('/') ? relative+'index.html' : relative+'.html'
    const html = url.pathname === '/sitemap.xml' ? sitemap : url.pathname.startsWith(mount) ? files[relative] ?? files[key] : undefined
    const redirected = url.pathname === '/docs/sitemap.xml'
    const req = new EventEmitter(); req.end = () => respond(Object.assign(Readable.from(html ? [Buffer.from(html)] : []), {
      statusCode: redirected ? 307 : html ? 200 : 404, headers: redirected ? { location: mount+'sitemap.xml' } : {}
    })); return req
  })
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { httpSiteSource, localSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(path.join(temp, 'library.db'), temp)
    for (const source of [await localSiteSource(build), httpSiteSource('https://www.example.com'+mount)]) {
      if (source.root.startsWith('https:')) files['api/app.html'] = files['api/app.html'].replace('</p>', '<img src="../images/missing.png" alt="Diagram"></p>')
      const id = await importDocSite(source, temp, db), [home, app] = db.listSitePages(id)
      assert.deepEqual(db.listSitePages(id).map(p => p.path), ['index.html', 'api/app'])
      const [homeNode, apiGroup] = db.siteNavChildren(id, null)
      assert.equal(homeNode.docId, home.id); assert.equal(apiGroup.title, 'api')
      assert.deepEqual(db.siteNavChildren(id, apiGroup.key).map(n => n.docId), [app.id])
      assert.ok(fs.readFileSync(path.join(temp, db.getDocument(home.id).filePath), 'utf8').includes(`moonbeam-doc://${app.id}#site-anchor-usage`))
      if (source.root.startsWith('https:')) {
        assert.deepEqual(urls.filter(u => u.endsWith('sitemap.xml')), [mount+'sitemap.xml', '/docs/sitemap.xml', '/sitemap.xml'])
        assert.deepEqual(urls.filter(u => !u.endsWith('sitemap.xml')).sort(), ['api/app','images/missing.png','index.html','old','zh/'].map(p => mount+p).sort())
        const archived = fs.readFileSync(path.join(temp, db.getDocument(app.id).filePath), 'utf8')
        assert.ok(archived.includes('Diagram')); assert.ok(!archived.includes('<img'))
        assert.equal(JSON.parse(db.siteSnapshot(id).pages.find(p => p.id === app.id).inputs).imagesComplete, false)
      }
      await resyncDocSite(id, temp, db); assert.equal(db.siteSnapshot(id).revision, 0)
      if (!source.root.startsWith('https:')) continue
      files['api/app.html'] = page('API 中文', 'zh'); files['old.html'] = '<html>Service unavailable</html>'
      await assert.rejects(resyncDocSite(id, temp, db), /无法确认/)
      assert.equal(db.siteSnapshot(id).revision, 0); assert.ok(db.getDocument(app.id))
      files['old.html'] = page('New page'); await resyncDocSite(id, temp, db)
      assert.deepEqual(db.listSitePages(id).map(p => p.path), ['index.html', 'old'])
      files['api/app.html'] = page('Back'); await resyncDocSite(id, temp, db)
      assert.equal(db.getDocument(app.id).title, 'Back')
      files['index.html'] = page('Other version', 'en', 'v2')
      await assert.rejects(resyncDocSite(id, temp, db), /首页的语言、版本/)
    }
  } finally { db?.close(); await vite.close(); fs.rmSync(temp, { recursive: true, force: true }) }
})

test('Docsite: merge collapsed Docusaurus sidebars on resume and publish menu-only updates atomically', async () => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-doc-sidebar-')), build = path.join(root, 'build')
  fs.mkdirSync(build); fs.mkdirSync(path.join(root, 'files'))
  const canonical = 'https://example.org/docs/'
  const paths = ['', 'model', 'api/app', 'api/browser', 'es', 'extra/faq']
  const link = (title, route) => `<li><a class="menu__link" href="${canonical}${route}">${title}</a></li>`
  function category(title, children, route = null) {
    const attr = route === null ? `role="button" href="${canonical}"` : `href="${canonical}${route}"`
    return `<li class="theme-doc-sidebar-item-category"><div><a class="menu__link menu__link--sublist" ${attr}><span>${title}</span></a></div>${children ? `<ul>${children}</ul>` : ''}</li>`
  }
  function write(route, label = 'Application') {
    const file = path.join(build, route ? route+'.html' : 'index.html')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const guide = route === '' ? link('Intro','') : route === 'model' ? link('Intro','') + link('Process model','model') : ''
    const api = route.startsWith('api/') ? category('Modules', link(label,'api/app') + link('Browser','api/browser') + link('Fragment','api/app#ready')) : ''
    const menu = category('Guide',guide) + category('API',api,'api/app') + category('Other language',link('Spanish','es'))
    fs.writeFileSync(file, `<html lang="${route === 'es' ? 'es' : 'en'}"><head><meta name="generator" content="Docusaurus"><meta name="docusaurus_tag" content="docs-default-current"><link rel="canonical" href="${canonical}"></head>
      <body><nav><a href="/blog">Blog</a></nav><aside><ul class="theme-doc-sidebar-menu">${route === 'es' ? link('Foreign sidebar','') : menu}</ul></aside><article><div class="theme-doc-markdown"><h1>${route || 'Introduction'}</h1><p>Body</p></div></article></body></html>`)
  }
  fs.writeFileSync(path.join(build, 'sitemap.xml'), `<urlset>${paths.map(p => `<url><loc>${canonical}${p}</loc></url>`).join('')}</urlset>`)
  paths.filter(p => p !== 'api/browser').forEach(p => write(p))
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { localSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    db = new LibraryDatabase(path.join(root,'library.db'), root)
    const source = await localSiteSource(build)
    await assert.rejects(importDocSite(source,root,db), /ENOENT/)
    const [partial] = db.listDocSites(); assert.equal(partial.readyCount, 3)
    write('api/browser')
    const id = await importDocSite(source,root,db); assert.equal(id,partial.id)
    const children = parent => db.siteNavChildren(id,parent), labels = parent => children(parent).map(n => n.title)
    assert.deepEqual(labels(null), ['Guide','API','extra'])
    const [guide, api, extra] = children(null)
    assert.equal(guide.docId,null); assert.deepEqual(labels(guide.key), ['Intro','Process model'])
    assert.equal(db.getDocument(api.docId).title,'api/app'); assert.deepEqual(labels(api.key), ['Modules'])
    assert.deepEqual(labels(extra.key), ['extra/faq'])
    const [modules] = children(api.key); assert.deepEqual(labels(modules.key), ['Application','Browser','Fragment'])
    const [app,,fragment] = children(modules.key); assert.equal(fragment.docId,app.docId); assert.equal(fragment.fragment,'ready')
    assert.deepEqual(db.siteNavTrail(id,app.docId,'ready'),[api.key,modules.key,fragment.key])
    const archived = db.getDocument(app.docId).filePath
    const before = db.siteNavEntries(id)
    await resyncDocSite(id,root,db); assert.equal(db.siteSnapshot(id).revision,0)
    write('api/app','App module'); write('api/browser','App module')
    fs.writeFileSync(path.join(build,'extra/faq.html'), '<html>Bad gateway</html>')
    await assert.rejects(resyncDocSite(id,root,db),/无法确认/)
    assert.deepEqual(db.siteNavEntries(id),before); assert.equal(db.siteSnapshot(id).revision,0)
    write('extra/faq'); await resyncDocSite(id,root,db)
    assert.deepEqual(labels(modules.key), ['App module','Browser','Fragment']); assert.deepEqual(labels(guide.key), ['Intro','Process model'])
    assert.equal(db.getDocument(app.docId).filePath,archived); assert.equal(db.siteSnapshot(id).revision,1)
  } finally { db?.close(); await vite.close(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('Docsite: Docusaurus subpage entry widens to mount root, isolates switchers, keeps entry navigable, and retries resets', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-doc-rebase-'))
  fs.mkdirSync(path.join(root, 'files'))
  const https = (await import('node:https')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')
  const docPage = ({ title, tag = 'docs-default-0.88', version = '0.88', next = '', extra = '' }) => `<html><head><title>${title}</title>
    <meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en">
    <meta name="docusaurus_tag" content="${tag}"><meta name="docusaurus_version" content="${version}">
    <link rel="canonical" href="https://example.org/docs/getting-started"></head><body>
    <nav class="navbar"><div class="dropdown"><ul class="dropdown__menu">
      <li><a class="dropdown__link dropdown__link--active" href="/docs/getting-started">Guides</a></li>
      <li><a class="dropdown__link" href="/docs/components">Components</a></li>
      <li><a class="dropdown__link" href="/architecture/overview">Architecture</a></li>
    </ul></div></nav>
    <nav class="secondaryNav_test"><div class="dropdown"><ul class="dropdown__menu">
      <li><a class="dropdown__link" href="/docs/next/getting-started">Next</a></li>
      <li><a class="dropdown__link dropdown__link--active" href="/docs/getting-started">0.88</a></li>
      <li><a class="dropdown__link" href="/docs/0.87/getting-started">0.87</a></li>
    </ul></div></nav>
    <aside><ul class="theme-doc-sidebar-menu">
      <li><a class="menu__link" href="/docs/getting-started">Introduction</a></li>
      <li><a class="menu__link" href="/docs/components">Components</a></li>
    </ul></aside>
    <article><div class="theme-doc-markdown"><h1>${title}</h1>${extra}</div></article>
    ${next ? `<a class="pagination-nav__link--next" href="${next}">Next</a>` : ''}
    </body></html>`
  const responses = new Map([
    ['/sitemap.xml', { type: 'text/xml', body: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[
      '/docs/getting-started', '/docs/components', '/docs/0.87/getting-started', '/docs/0.87/other', '/docs/next/getting-started', '/architecture/overview'
    ].map(p => `<url><loc>https://example.org${p}</loc></url>`).join('')}</urlset>` }],
    ['/docs/getting-started', { type: 'text/html', etag: '"gs-v1"', body: docPage({
      title: 'Introduction', next: '/docs/components',
      extra: '<p><img src="/docs/assets/arch.svg" alt="Arch"><a href="/docs/0.87/getting-started">Legacy</a></p>'
    }) }],
    ['/docs/components', { type: 'text/html', etag: '"comp-v1"', body: docPage({ title: 'Components', extra: '<p>Built-ins</p>' }) }],
    ['/architecture/overview', { type: 'text/html', etag: '"arch-v1"', body: docPage({ title: 'Arch', tag: 'docs-architecture-current', version: 'current' }) }],
    ['/docs/assets/arch.svg', { type: 'image/svg+xml', etag: '"svg-v1"', body: svgBytes }],
  ])
  const calls = []
  let failOnce = true
  t.mock.method(https, 'request', (url, opts, respond) => {
    calls.push(url.pathname)
    const req = new EventEmitter()
    req.end = () => {
      if (url.pathname === '/docs/components' && failOnce) {
        failOnce = false
        req.emit('error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
        return
      }
      const entry = responses.get(url.pathname)
      if (!entry) {
        respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
        return
      }
      if (entry.etag && opts.headers['If-None-Match'] === entry.etag) {
        respond(Object.assign(Readable.from([]), { statusCode: 304, headers: { etag: entry.etag } }))
        return
      }
      respond(Object.assign(Readable.from([Buffer.from(entry.body)]), {
        statusCode: 200,
        headers: { 'content-type': entry.type, ...(entry.etag ? { etag: entry.etag } : {}) }
      }))
    }
    return req
  })
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const id = await importDocSite(httpSiteSource('https://example.org/docs/getting-started'), root, db)
    assert.deepEqual(db.listSitePages(id).map(p => p.path), ['getting-started', 'components'])
    assert.equal(calls.some(p => p.includes('/docs/0.87/') || p.includes('/docs/next/')), false)
    assert.equal(calls.includes('/docs/'), false)
    const [site] = db.listDocSites(id)
    const [gs, comp] = db.listSitePages(id)
    assert.equal(site.openPageId, gs.id)
    assert.deepEqual({ ...db.siteNeighbors(gs.id).next }, { id: comp.id, title: 'Components' })
    const archived = fs.readFileSync(path.join(root, db.getDocument(gs.id).filePath), 'utf8')
    assert.match(archived, /src="moonbeam-asset:\/\/files\/site-[\w-]+-assets\/[\da-f]{64}\.svg"/)
    assert.ok(archived.includes('href="https://example.org/docs/0.87/getting-started"'))
    assert.ok(!archived.includes('moonbeam-doc://'))
    await resyncDocSite(id, root, db)
    assert.equal(db.siteSnapshot(id).revision, 0)
  } finally { db?.close(); await vite.close(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('Docsite: Docusaurus landing discovery, multi-sidebar widening, origin/data images, reader block parity, and unsupported sites', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-doc-landing-'))
  fs.mkdirSync(path.join(root, 'files'))
  const { DOMParser, parseHTML } = await import('linkedom')
  const prevDOMParser = globalThis.DOMParser
  globalThis.DOMParser = class {
    parseFromString(str, type) {
      return type === 'text/html' && !/<body\b/i.test(str)
        ? parseHTML(`<!doctype html><html><body>${str}</body></html>`).document
        : new DOMParser().parseFromString(str, type)
    }
  }
  const https = (await import('node:https')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
  const docHtml = (title, sidebar, body) => `<html><head><title>${title}</title>
    <meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en">
    <meta name="docusaurus_tag" content="docs-default-current"><meta name="docusaurus_version" content="current">
    <link rel="canonical" href="https://docs.example/docs/dxl/intro"></head><body>
    <nav class="navbar"><a href="/docs/dxl/intro">DXL</a><a href="/docs/systems/guide">Systems</a></nav>
    <aside><ul class="theme-doc-sidebar-menu">${sidebar}</ul></aside>
    <article><div class="theme-doc-markdown">${body}</div></article></body></html>`
  const responses = new Map([
    ['/sitemap.xml', { type: 'text/xml', body: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[
      '/', '/blog', '/docs/dxl/intro', '/docs/systems/guide'
    ].map(p => `<url><loc>https://docs.example${p}</loc></url>`).join('')}</urlset>` }],
    ['/', { type: 'text/html', etag: '"home-v1"', body: `<html><head><title>Portal</title>
      <meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en">
      <meta name="docusaurus_tag" content="default"></head><body>
      <main><a href="/docs/dxl/intro">DXL Docs</a><a href="/docs/systems/guide">Systems</a><a href="/blog">Blog</a></main></body></html>` }],
    ['/docs/dxl/intro', { type: 'text/html', etag: '"intro-v1"', body: docHtml(
      'DXL Intro',
      '<li><a class="menu__link" href="/docs/dxl/intro">Intro</a></li>',
      `<h1 id="intro">Intro</h1><p>Lead <a href="/docs/systems/guide#spec">Spec</a></p>
       <p><img src="/assets/images/diagram.png" alt="Diagram"><img src="data:image/png;base64,${png.toString('base64')}" alt="Inline"></p>
       <h2>Details</h2><ul><li>One</li><li>Two</li></ul>`
    ) }],
    ['/docs/systems/guide', { type: 'text/html', etag: '"sys-v1"', body: docHtml(
      'Systems Guide',
      '<li><a class="menu__link" href="/docs/systems/guide">Guide</a></li>',
      '<h1 id="spec">Guide</h1><p><img src="data:image/png;base64,AAAA" alt="BrokenInline"></p>'
    ) }],
    ['/assets/images/diagram.png', { type: 'image/png', etag: '"diag-v1"', body: png }],
    ['/blog/only', { type: 'text/html', body: '<html><head><title>Blog</title><meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en"><meta name="docusaurus_tag" content="default"></head><body><main><a href="/blog/post">Post</a></main></body></html>' }],
  ])
  t.mock.method(https, 'request', (url, opts, respond) => {
    const req = new EventEmitter()
    req.end = () => {
      if (url.pathname === '/assets/images/redirect.png') {
        respond(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: 'https://evil.example/a.png' } }))
        return
      }
      const entry = responses.get(url.pathname)
      if (!entry) {
        respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
        return
      }
      if (entry.etag && opts.headers['If-None-Match'] === entry.etag) {
        respond(Object.assign(Readable.from([]), { statusCode: 304, headers: { etag: entry.etag } }))
        return
      }
      respond(Object.assign(Readable.from([Buffer.from(entry.body)]), {
        statusCode: 200,
        headers: { 'content-type': entry.type, ...(entry.etag ? { etag: entry.etag } : {}) }
      }))
    }
    return req
  })
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { parseFlowDocument } = await vite.ssrLoadModule('/src/renderer/src/engine/docParser.ts')
    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const src = httpSiteSource('https://docs.example/')
    assert.equal(src.externalImages.resolve('/assets/images/diagram.png'), null)
    const subSrc = src.rebase('/docs/')
    assert.equal(subSrc.originImages.resolve('dxl/intro', '/assets/images/diagram.png'), 'https://docs.example/assets/images/diagram.png')
    await assert.rejects(subSrc.originImages.read('https://docs.example/assets/images/redirect.png'), /范围/)

    const id = await importDocSite(src, root, db)
    assert.deepEqual(db.listSitePages(id).map(p => p.path), ['dxl/intro', 'systems/guide'])
    const [intro, guide] = db.listSitePages(id)
    assert.equal(db.listDocSites(id)[0].openPageId, intro.id)
    const introHtml = fs.readFileSync(path.join(root, db.getDocument(intro.id).filePath))
    const introDom = new DOMParser().parseFromString(`<div>${introHtml.toString('utf8')}</div>`, 'text/html')
    const archivedImgs = [...introDom.querySelectorAll('img')]
    assert.equal(archivedImgs.length, 2)
    for (const img of archivedImgs) {
      const s = img.getAttribute('src')
      assert.match(s, /^moonbeam-asset:\/\/files\/site-[\w-]+-assets\/[\da-f]{64}\.png$/)
      assert.ok(fs.existsSync(path.join(root, s.slice('moonbeam-asset://'.length))))
    }
    assert.equal(JSON.parse(db.siteSnapshot(id).pages.find(p => p.id === intro.id).inputs).imagesComplete, true)
    assert.equal(JSON.parse(db.siteSnapshot(id).pages.find(p => p.id === guide.id).inputs).imagesComplete, false)
    assert.ok(fs.readFileSync(path.join(root, db.getDocument(guide.id).filePath), 'utf8').includes('BrokenInline'))

    // Verify block indices & chunks match reader parseFlowDocument('html', ...)
    const chunks = db.getChunks(intro.id)
    const parsed = await parseFlowDocument('html', introHtml, { archivedChunks: chunks })
    const domBlockIndices = [...introDom.querySelectorAll('[data-block-index]')].map(e => Number(e.getAttribute('data-block-index')))
    assert.deepEqual(domBlockIndices, [0, 1, 2, 3, 4])
    assert.equal(parsed.sections[0].minBlockIndex, 0)
    assert.equal(parsed.sections.at(-1).maxBlockIndex, 4)
    assert.deepEqual(parsed.toc.map(t => t.title), ['Intro', 'Details'])

    // Resync with 304 keeps origin & data images without bumping revision
    await resyncDocSite(id, root, db)
    assert.equal(db.siteSnapshot(id).revision, 0)

    // Unsupported Docusaurus blog-only site with no docs pages fails clearly
    await assert.rejects(importDocSite(httpSiteSource('https://docs.example/blog/only'), root, db), /包含正文和语言、版本标记/)
  } finally {
    globalThis.DOMParser = prevDOMParser
    db?.close(); await vite.close(); fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Docsite plugins: siteProfiles manifest validation, main.js requirement, toggle, and safe mode', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-profiles-'))
  const pluginsDir = path.join(root, 'plugins')
  const pkgMissingMain = path.join(root, 'pkg-no-main')
  const pkgValid = path.join(root, 'pkg-valid')
  fs.mkdirSync(path.join(pkgMissingMain, 'profiles'), { recursive: true })
  fs.mkdirSync(path.join(pkgValid, 'profiles'), { recursive: true })

  const vite = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
      load(id) { return id === '\0test-electron' ? 'export const app = { getAppPath: () => process.cwd() }' : null }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { validatePluginManifest, validateSiteProfile } = await vite.ssrLoadModule('/src/shared/plugins.ts')
    const { PluginManager } = await vite.ssrLoadModule('/src/main/pluginManager.ts')

    assert.equal(validatePluginManifest({
      id: 'bad-perm', name: 'Bad', version: '1.0.0', permissions: [], siteProfiles: ['profiles/vp.json']
    }).ok, false)
    assert.equal(validatePluginManifest({
      id: 'bad-path', name: 'Bad', version: '1.0.0', permissions: ['sites:profile'], siteProfiles: ['../vp.json']
    }).ok, false)
    assert.equal(validateSiteProfile({
      id: 'docusaurus', marker: 'meta', body: 'main', enum: { mode: 'sitemap' }
    }).ok, false)

    const validProfile = {
      id: 'mkdocs-custom',
      name: 'MkDocs Material',
      marker: 'meta[name="generator"][content^="mkdocs"]',
      body: '.md-content article',
      remove: '.headerlink, script, style',
      sidebar: '.md-nav--primary',
      next: 'a[rel="next"]',
      enum: { mode: 'search-json', path: 'search/search_index.json', itemsKey: 'docs', locationKey: 'location' }
    }
    const manifestJson = {
      id: 'mkdocs-mount',
      name: 'MkDocs Mount',
      version: '1.0.0',
      description: 'Mount MkDocs docsites',
      author: 'tester',
      main: 'main.js',
      permissions: ['sites:profile'],
      siteProfiles: ['profiles/mkdocs.json']
    }
    fs.writeFileSync(path.join(pkgMissingMain, 'manifest.json'), JSON.stringify(manifestJson))
    fs.writeFileSync(path.join(pkgMissingMain, 'profiles/mkdocs.json'), JSON.stringify(validProfile))

    let safeMode = false
    const manager = new PluginManager(
      pluginsDir,
      { getPublicSettings: () => ({ pluginSafeMode: safeMode, pluginRegistryUrl: '' }) },
      { streamChat: async () => {} }
    )
    assert.throws(() => manager.installFromLocalDir(pkgMissingMain), /缺少入口文件/)

    fs.writeFileSync(path.join(pkgValid, 'manifest.json'), JSON.stringify(manifestJson))
    fs.writeFileSync(path.join(pkgValid, 'main.js'), 'throw new Error("must not execute main.js on docsite load")')
    fs.writeFileSync(path.join(pkgValid, 'profiles/mkdocs.json'), JSON.stringify(validProfile))

    const rec = manager.installFromLocalDir(pkgValid)
    assert.deepEqual(rec.manifest.siteProfiles, ['profiles/mkdocs.json'])
    assert.equal(manager.listEnabledSiteProfiles().length, 1)
    assert.equal(manager.listEnabledSiteProfiles()[0].id, 'mkdocs-custom')

    manager.setEnabled('mkdocs-mount', false)
    assert.deepEqual(manager.listEnabledSiteProfiles(), [])
    manager.setEnabled('mkdocs-mount', true)
    assert.equal(manager.listEnabledSiteProfiles().length, 1)

    safeMode = true
    assert.deepEqual(manager.listEnabledSiteProfiles(), [])
  } finally { await vite.close(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('Docsite hybrid L2/L3 & plugin mounting: sitemapindex, plugin search-json, CSR fallback, and SSRF guard', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-hybrid-'))
  fs.mkdirSync(path.join(root, 'files'))
  let winDestroyed = false, storageCleared = false, beforeRequestHook = null
  const mockSession = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {},
    webRequest: { onBeforeRequest(fn) { beforeRequestHook = fn } },
    async clearStorageData() { storageCleared = true }
  }
  const vite = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-browser-stub',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron-browser' : null },
      load(id) {
        return id === '\0test-electron-browser'
          ? `export const session = { fromPartition: () => globalThis.__mockSiteSession };
             export class BrowserWindow {
               constructor() {
                 this.webContents = {
                   setAudioMuted() {},
                   setWindowOpenHandler() {},
                   once(ev, cb) { if (ev === 'did-finish-load') setImmediate(cb) },
                   on() {},
                   removeListener() {},
                   async executeJavaScript() {
                     if (globalThis.__onMockExec) await globalThis.__onMockExec()
                     return { html: '<html><body><h1>JS Rendered</h1></body></html>', finalUrl: 'https://spa.example/' }
                   }
                 }
               }
               async loadURL() {}
               isDestroyed() { return false }
               destroy() { globalThis.__mockWinDestroyed() }
             }`
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  globalThis.__mockSiteSession = mockSession
  globalThis.__mockWinDestroyed = () => { winDestroyed = true }

  const https = (await import('node:https')).default
  const dns = (await import('node:dns')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

  let evilSitemap = false
  const routes = new Map([
    // Host 1: MkDocs plugin site (static search-json)
    ['https://mkdocs.example/', { type: 'text/html', etag: '"m1"', body: `<html><head><title>MkDocs</title><meta name="generator" content="mkdocs-1.6"></head><body>
      <nav class="md-nav--primary"><ul><li><a href="guide/">Guide</a></li></ul></nav>
      <div class="md-content"><article><h1>Home</h1><p>Start <a href="guide/">here</a></p></article></div></body></html>` }],
    ['https://mkdocs.example/search/search_index.json', { type: 'application/json', body: JSON.stringify({ docs: [{ location: '' }, { location: 'guide/' }] }) }],
    ['https://mkdocs.example/guide/', { type: 'text/html', etag: '"m2"', body: `<html><head><title>Guide</title><meta name="generator" content="mkdocs-1.6"></head><body>
      <div class="md-content"><article><h1>Guide</h1><p>Body</p></article></div></body></html>` }],

    // Host 2: Docusaurus with sitemapindex
    ['https://idx.example/docs/', { type: 'text/html', etag: '"i0"', body: `<html><head><title>Index Docs</title><meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en"><meta name="docusaurus_tag" content="docs-default-current"><link rel="canonical" href="https://idx.example/docs/"></head><body><article><div class="theme-doc-markdown"><h1>Index</h1><p>Hi</p></div></article></body></html>` }],
    ['https://idx.example/sitemap.xml', { type: 'text/xml', body: () => `<sitemapindex>${evilSitemap ? '<sitemap><loc>https://evil.example/s.xml</loc></sitemap>' : '<sitemap><loc>https://idx.example/sitemap-docs.xml</loc></sitemap>'}</sitemapindex>` }],
    ['https://idx.example/sitemap-docs.xml', { type: 'text/xml', body: '<urlset><url><loc>https://idx.example/docs/</loc></url><url><loc>https://idx.example/docs/sub</loc></url></urlset>' }],
    ['https://idx.example/docs/sub', { type: 'text/html', etag: '"i1"', body: `<html><head><title>Sub</title><meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en"><meta name="docusaurus_tag" content="docs-default-current"><link rel="canonical" href="https://idx.example/docs/sub"></head><body><article><div class="theme-doc-markdown"><h1>Sub</h1><p>Ok</p></div></article></body></html>` }],

    // Host 3: SPA/VitePress-style CSR plugin site (L2 entry + L1 static + L3 CSR page)
    ['https://spa.example/', { type: 'text/html', etag: '"s0"', body: '<html><head><title></title></head><body><div id="app">Loading</div></body></html>' }],
    ['https://spa.example/guide', { type: 'text/html', etag: '"s1"', body: '<html><head><title>Guide</title></head><body><div id="VPContent"><div class="vp-doc"><h1>Static Guide</h1><p><img srcset="/assets/hero.png 2x" alt="Hero"></p></div></div></body></html>' }],
    ['https://spa.example/csr-page', { type: 'text/html', etag: '"s2"', body: '<html><head><title>CSR</title></head><body><div id="VPContent"><div class="vp-doc"></div></div></body></html>' }],
    ['https://spa.example/assets/hero.png', { type: 'image/png', etag: '"img1"', body: png }],
  ])

  t.mock.method(https, 'request', (url, opts, respond) => {
    const req = new EventEmitter()
    req.end = () => {
      const entry = routes.get(url.href)
      if (!entry) {
        respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
        return
      }
      if (entry.etag && opts.headers['If-None-Match'] === entry.etag) {
        respond(Object.assign(Readable.from([]), { statusCode: 304, headers: { etag: entry.etag } }))
        return
      }
      const body = typeof entry.body === 'function' ? entry.body() : entry.body
      respond(Object.assign(Readable.from([Buffer.from(body)]), {
        statusCode: 200,
        headers: { 'content-type': entry.type, ...(entry.etag ? { etag: entry.etag } : {}) }
      }))
    }
    return req
  })

  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { checkSiteHostSafety } = await vite.ssrLoadModule('/src/main/sites/siteConnection.ts')
    const { createElectronSiteBrowser } = await vite.ssrLoadModule('/src/main/sites/siteBrowser.ts')

    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const mkdocsProfile = {
      id: 'mkdocs-custom',
      marker: 'meta[name="generator"][content^="mkdocs"]',
      body: '.md-content article',
      remove: '.headerlink, script, style',
      sidebar: '.md-nav--primary',
      enum: { mode: 'search-json', path: 'search/search_index.json', itemsKey: 'docs', locationKey: 'location' }
    }
    const spaProfile = {
      id: 'vitepress-spa',
      marker: '#VPContent',
      body: '.vp-doc',
      remove: 'script, style',
      sidebar: '.vp-sidebar',
      enum: { mode: 'render-links' },
      browser: { mode: 'auto', readySelector: '.vp-doc' }
    }

    // 1. Plugin profile import & disabled-plugin protection on resync
    const mkId = await importDocSite(httpSiteSource('https://mkdocs.example/'), root, db, undefined, undefined, undefined, {
      profiles: [mkdocsProfile]
    })
    const mkPages = db.listSitePages(mkId)
    assert.deepEqual(mkPages.map(p => p.path), ['index.html', 'guide'])
    assert.ok(fs.readFileSync(path.join(root, db.getDocument(mkPages[0].id).filePath), 'utf8').includes(`moonbeam-doc://${mkPages[1].id}`))
    await assert.rejects(resyncDocSite(mkId, root, db, { profiles: [] }), /启用对应插件并关闭安全模式/)
    await resyncDocSite(mkId, root, db, { profiles: [mkdocsProfile] })
    assert.equal(db.siteSnapshot(mkId).revision, 0)

    // 2. Docusaurus sitemapindex + cross-origin child sitemap rejection
    const idxId = await importDocSite(httpSiteSource('https://idx.example/docs/'), root, db)
    assert.deepEqual(db.listSitePages(idxId).map(p => p.path), ['index.html', 'sub'])
    evilSitemap = true
    await assert.rejects(importDocSite(httpSiteSource('https://idx.example/docs/'), root, db), /超出文档站 sitemap 范围/)
    evilSitemap = false

    // 3. L2 entry discovery + L1 fast static page + L3 CSR page rendering with script stripping
    const renderCalls = []
    const mockRender = async (req) => {
      renderCalls.push(req.url)
      if (req.url === 'https://spa.example/') {
        return {
          finalUrl: 'https://spa.example/',
          html: '<html><head><title>SPA Docs</title></head><body><div id="VPContent"><nav class="vp-sidebar"><a href="/guide">Guide</a><a href="/csr-page">CSR</a></nav><div class="vp-doc"><h1>Intro</h1><p>Booted</p></div></div></body></html>'
        }
      }
      if (req.url === 'https://spa.example/csr-page') {
        return {
          finalUrl: 'https://spa.example/csr-page',
          html: '<html><head><title>CSR Page</title></head><body><div id="VPContent"><div class="vp-doc"><h1>Dynamic</h1><script>alert(1)</script><p onclick="evil()">CSR Content</p></div></div></body></html>'
        }
      }
      throw new Error(`unexpected render ${req.url}`)
    }
    const spaId = await importDocSite(httpSiteSource('https://spa.example/'), root, db, undefined, undefined, undefined, {
      profiles: [spaProfile],
      renderPage: mockRender
    })
    assert.deepEqual(renderCalls, ['https://spa.example/', 'https://spa.example/csr-page'])
    const [spaIntro, spaGuide, spaCsr] = db.listSitePages(spaId)
    assert.equal(db.listDocSites(spaId)[0].title, 'SPA Docs')
    assert.ok(fs.readFileSync(path.join(root, db.getDocument(spaGuide.id).filePath), 'utf8').includes('moonbeam-asset://'))
    const csrArchived = fs.readFileSync(path.join(root, db.getDocument(spaCsr.id).filePath), 'utf8')
    assert.ok(csrArchived.includes('CSR Content') && !csrArchived.includes('<script') && !csrArchived.includes('onclick'))
    assert.equal(db.getChunks(spaIntro.id).length > 0, true)

    // 4. SSRF guard & Electron sandbox webRequest interception
    assert.equal(await checkSiteHostSafety(new URL('http://127.0.0.1/')), false)
    assert.equal(await checkSiteHostSafety(new URL('http://169.254.169.254/latest')), false)
    assert.equal(await checkSiteHostSafety(new URL('http://192.168.1.5/')), false)
    assert.equal(await checkSiteHostSafety(new URL('http://192.168.1.5/docs'), undefined, undefined, 'http://192.168.1.5'), true)
    assert.equal(await checkSiteHostSafety(new URL('http://192.168.1.9/'), undefined, undefined, 'http://192.168.1.5'), false)

    t.mock.method(dns.promises, 'lookup', async () => [{ address: '198.18.0.5', family: 4 }])
    t.mock.method(https, 'get', (_u, _opts, cb) => {
      cb(Object.assign(Readable.from([JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '93.184.215.14' }] })]), { statusCode: 200 }))
      return new EventEmitter()
    })
    assert.equal(await checkSiteHostSafety(new URL('https://docs.example/'), async () => 'DIRECT'), false)
    assert.equal(await checkSiteHostSafety(new URL('https://docs.example/'), async () => 'PROXY 127.0.0.1:7897'), true)

    const browser = createElectronSiteBrowser(async () => 'PROXY 127.0.0.1:7897')
    const checkWebReq = (reqUrl, resourceType) => new Promise((ok) => beforeRequestHook({ url: reqUrl, resourceType }, (r) => ok(r.cancel)))
    let activeChecks = null
    globalThis.__onMockExec = async () => {
      activeChecks = {
        evilXhr: await checkWebReq('https://evil.example/api', 'xhr'),
        loopbackScript: await checkWebReq('http://127.0.0.1:8080/a.js', 'script'),
        publicCss: await checkWebReq('https://docs.example/style.css', 'stylesheet'),
        sameXhr: await checkWebReq('https://spa.example/data.json', 'xhr'),
      }
    }
    const sbRes = await browser.render({ url: 'https://spa.example/', scopeOrigin: 'https://spa.example' })
    assert.ok(sbRes.html.includes('JS Rendered'))
    assert.deepEqual(activeChecks, { evilXhr: true, loopbackScript: true, publicCss: false, sameXhr: false })
    // Once render settles, activeReq resets to null (fail-closed)
    assert.equal(await checkWebReq('https://docs.example/style.css', 'stylesheet'), true)
    await browser.dispose()
    assert.equal(winDestroyed, true)
    assert.equal(storageCleared, true)
  } finally {
    delete globalThis.__onMockExec
    delete globalThis.__mockSiteSession
    delete globalThis.__mockWinDestroyed
    db?.close(); await vite.close(); fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Docsite HTTP transport: decodes gzip/br, blocks zip bombs, and retries 429 cleanly', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const https = (await import('node:https')).default
  const zlib = await import('node:zlib')
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const calls = []
  let rateLimitedOnce = true
  t.mock.method(https, 'request', (url, opts, respond) => {
    calls.push({ path: url.pathname, enc: opts.headers['Accept-Encoding'] })
    const req = new EventEmitter()
    req.end = () => {
      if (url.pathname === '/v1/index.html') {
        if (rateLimitedOnce) {
          rateLimitedOnce = false
          respond(Object.assign(Readable.from([]), { statusCode: 429, headers: { 'retry-after': '0' } }))
          return
        }
        respond(Object.assign(Readable.from([zlib.gzipSync(Buffer.from('<h1>Compressed</h1>'))]), {
          statusCode: 200,
          headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', etag: '"gz1"' }
        }))
        return
      }
      if (url.pathname === '/v1/br.html') {
        respond(Object.assign(Readable.from([zlib.brotliCompressSync(Buffer.from('<h1>Brotli</h1>'))]), {
          statusCode: 200,
          headers: { 'content-type': 'text/html', 'content-encoding': 'br' }
        }))
        return
      }
      if (url.pathname === '/v1/bomb.png') {
        // Huge zero buffer compresses to tiny gzip payload (< 100 KB), exceeding 8 MiB image limit after decompression.
        const huge = zlib.gzipSync(Buffer.alloc(9 * 1024 * 1024))
        respond(Object.assign(Readable.from([huge]), {
          statusCode: 200,
          headers: { 'content-type': 'image/png', 'content-encoding': 'gzip', 'content-length': String(huge.length) }
        }))
        return
      }
      respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
    }
    return req
  })
  try {
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const src = httpSiteSource('https://docs.example/v1/')
    const idx = await src.read('index.html')
    assert.equal(idx.bytes.toString('utf8'), '<h1>Compressed</h1>')
    assert.ok(calls.every(c => c.enc === 'gzip, deflate, br'))
    assert.equal(calls.filter(c => c.path === '/v1/index.html').length, 2)
    assert.equal((await src.read('br.html')).bytes.toString('utf8'), '<h1>Brotli</h1>')
    await assert.rejects(src.originImages.read('https://docs.example/v1/bomb.png'), /过大/)
  } finally {
    await vite.close()
  }
})

test('Docsite lazy read-through image cache: skips remote images during import, caches permanently on first read, supports full cache, resync pruning, and Bookshelf status', async t => {
  const vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    plugins: [{ name: 'omit-pdf-cover', enforce: 'pre',
      resolveId(id) { return id === '../engine/bookCover' ? '\0book-cover' : null },
      load(id) { return id === '\0book-cover' ? 'export const getPdfCover = () => null' : null }
    }],
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const https = (await import('node:https')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-lazy-assets-'))
  fs.mkdirSync(path.join(root, 'files'))

  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
  const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;')
  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')
  const dataPng = `data:image/png;base64,${pngBytes.toString('base64')}`

  let guideHtml = `<html lang="en"><head><title>Guide</title><meta name="generator" content="Docusaurus"><meta name="docusaurus_tag" content="docs-default-current"><link rel="canonical" href="https://docs.example/v1/guide"></head>
    <body><aside><ul class="theme-doc-sidebar-menu"><li><a href="/v1/">Home</a></li><li><a href="/v1/guide">Guide</a></li></ul></aside>
    <article><div class="theme-doc-markdown"><h1>Guide</h1>
      <img src="${dataPng}" alt="Inline">
      <img src="images/diagram.png" alt="Diagram">
      <img src="/static/banner.gif" alt="Banner">
      <img src="https://badges.example/ok.svg" alt="Badge">
      <img src="https://badges.example/missing.png" alt="Missing">
    </div></article></body></html>`
  const homeHtml = `<html lang="en"><head><title>Home</title><meta name="generator" content="Docusaurus"><meta name="docusaurus_tag" content="docs-default-current"><link rel="canonical" href="https://docs.example/v1/"></head>
    <body><aside><ul class="theme-doc-sidebar-menu"><li><a href="/v1/">Home</a></li><li><a href="/v1/guide">Guide</a></li></ul></aside>
    <article><div class="theme-doc-markdown"><h1>Home</h1><p>Welcome</p></div></article></body></html>`
  const sitemapXml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://docs.example/v1/</loc></url><url><loc>https://docs.example/v1/guide</loc></url></urlset>`

  let offline = false
  let guideEtag = '"g-v1"'
  const assetCalls = []
  t.mock.method(https, 'request', (url, opts, respond) => {
    const req = new EventEmitter()
    req.end = () => {
      if (url.hostname === 'badges.example' || url.pathname.endsWith('.png') || url.pathname.endsWith('.gif')) {
        assetCalls.push(url.href)
      }
      if (offline) {
        req.emit('error', Object.assign(new Error('offline'), { code: 'ENOTFOUND' }))
        return
      }
      if (url.href === 'https://docs.example/v1/' || url.href === 'https://docs.example/v1/index.html') {
        if (opts.headers['If-None-Match'] === '"home-v1"') {
          respond(Object.assign(Readable.from([]), { statusCode: 304, headers: {} }))
          return
        }
        respond(Object.assign(Readable.from([Buffer.from(homeHtml)]), { statusCode: 200, headers: { 'content-type': 'text/html', etag: '"home-v1"' } }))
        return
      }
      if (url.href === 'https://docs.example/sitemap.xml') {
        respond(Object.assign(Readable.from([Buffer.from(sitemapXml)]), { statusCode: 200, headers: { 'content-type': 'text/xml' } }))
        return
      }
      if (url.href === 'https://docs.example/v1/guide' || url.href === 'https://docs.example/v1/guide/index.html') {
        if (opts.headers['If-None-Match'] === guideEtag) {
          respond(Object.assign(Readable.from([]), { statusCode: 304, headers: {} }))
          return
        }
        respond(Object.assign(Readable.from([Buffer.from(guideHtml)]), { statusCode: 200, headers: { 'content-type': 'text/html', etag: guideEtag } }))
        return
      }
      if (url.href === 'https://docs.example/v1/images/diagram.png') {
        respond(Object.assign(Readable.from([pngBytes]), { statusCode: 200, headers: { 'content-type': 'image/png', etag: '"diag-1"' } }))
        return
      }
      if (url.href === 'https://docs.example/static/banner.gif') {
        respond(Object.assign(Readable.from([gifBytes]), { statusCode: 200, headers: { 'content-type': 'image/gif', etag: '"ban-1"' } }))
        return
      }
      if (url.href === 'https://badges.example/ok.svg') {
        respond(Object.assign(Readable.from([svgBytes]), { statusCode: 200, headers: { 'content-type': 'image/svg+xml', etag: '"svg-1"' } }))
        return
      }
      respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
    }
    return req
  })

  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { SiteAssetCacheManager } = await vite.ssrLoadModule('/src/main/sites/siteAssetCache.ts')
    const { Bookshelf } = await vite.ssrLoadModule('/src/renderer/src/components/Bookshelf.tsx')
    const { parseHTML } = await import('linkedom')

    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const siteId = await importDocSite(
      httpSiteSource('https://docs.example/v1/'),
      root,
      db,
      undefined,
      undefined,
      undefined,
      { lazyAssets: true }
    )

    // 1. Remote images skipped on import, inline data URI kept, pendingAssetCount = 4.
    assert.deepEqual(assetCalls, [])
    const site = db.listDocSites(siteId)[0]
    assert.equal(site.pendingAssetCount, 4)
    assert.equal(db.isSiteLazyAssets(siteId), true)

    const guideDoc = db.getDocument(db.listSitePages(siteId).find(p => p.path === 'guide').id)
    const guideFileHtml = fs.readFileSync(path.join(root, guideDoc.filePath), 'utf8')
    const cacheUrls = [...guideFileHtml.matchAll(/moonbeam-asset:\/\/files\/site-[^/]+-assets\/([a-f0-9]+\.cache)/g)].map(m => m[1])
    assert.equal(cacheUrls.length, 4)
    const assetDir = path.join(root, 'files', `site-${siteId}-assets`)
    assert.equal(fs.readdirSync(assetDir).filter(f => f.endsWith('.cache')).length, 0)

    // Verify Bookshelf keeps clean DocSite card format label without noisy pending-cache text.
    const shelfDom = parseHTML(renderToStaticMarkup(createElement(Bookshelf, {
      view: 'all', docs: [], filters: { format: 'all', sort: 'recent' },
      syncingSites: new Set(), cachingSites: new Set(), sites: [site]
    }))).document
    assert.equal(shelfDom.querySelector('.book-card-format').textContent.trim(), 'DocSite')
    assert.equal(site.pendingAssetCount, 4)

    // 2. SSRF guard + Read-Through caching + Offline replay.
    const cacheMgr = new SiteAssetCacheManager(db, root)
    assert.equal(await cacheMgr.serveSiteAsset(siteId, 'deadbeefdeadbeefdeadbeefdeadbeef.cache', path.join(assetDir, 'deadbeefdeadbeefdeadbeefdeadbeef.cache')), null)

    const diagStored = cacheUrls[0]
    const firstRead = await cacheMgr.serveSiteAsset(siteId, diagStored, path.join(assetDir, diagStored))
    assert.equal(firstRead.mime, 'image/png')
    assert.deepEqual(firstRead.bytes, pngBytes)
    assert.equal(assetCalls.length, 1)
    assert.equal(db.listDocSites(siteId)[0].pendingAssetCount, 3)

    // Go offline: reading the same image again succeeds purely from disk cache.
    offline = true
    const offlineRead = await cacheMgr.serveSiteAsset(siteId, diagStored, path.join(assetDir, diagStored))
    assert.equal(offlineRead.mime, 'image/png')
    assert.deepEqual(offlineRead.bytes, pngBytes)
    assert.equal(assetCalls.length, 1)

    // 3. Full cache catches remaining valid images and skips permanent 404 without staying pending.
    offline = false
    const fullRes = await cacheMgr.cacheSiteAssets(siteId)
    assert.equal(fullRes.cached, 2)
    assert.equal(fullRes.failed, 1)
    assert.equal(fullRes.cancelled, false)
    assert.equal(fullRes.site.pendingAssetCount, 0)

    // 4. Resync skips cached/lazy assets on 304 and prunes removed lazy assets when HTML updates.
    assetCalls.length = 0
    await resyncDocSite(siteId, root, db)
    assert.deepEqual(assetCalls, [])
    assert.ok(fs.existsSync(path.join(assetDir, diagStored)))

    // Update guide HTML to drop diagram.png and missing.png.
    guideEtag = '"g-v2"'
    guideHtml = guideHtml.replace('<img src="images/diagram.png" alt="Diagram">', '').replace('<img src="https://badges.example/missing.png" alt="Missing">', '')
    await resyncDocSite(siteId, root, db)
    assert.deepEqual(assetCalls, [])
    assert.equal(fs.existsSync(path.join(assetDir, diagStored)), false)
    assert.equal(db.getSiteAsset(siteId, diagStored), null)
    assert.ok(fs.existsSync(path.join(assetDir, cacheUrls[1])))
    assert.equal(db.listDocSites(siteId)[0].pendingAssetCount, 0)
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Docsite audit fixes: entry 302 + meta refresh redirects, large Sphinx HEAD-skip + 503 backoff, and SSRF invariants', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-audit-sphinx-'))
  fs.mkdirSync(path.join(root, 'files'))
  const https = (await import('node:https')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const names = ['index', ...Array.from({ length: 19 }, (_, k) => `p${k + 1}`)]
  const requests = []
  let transient503 = true
  t.mock.method(https, 'request', (url, opts, respond) => {
    requests.push([opts.method, url.href])
    const req = new EventEmitter()
    req.end = () => {
      if (url.href === 'https://docs.example/index.html') {
        respond(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: 'https://www.example.org/docs/latest/index.html' } }))
        return
      }
      if (url.href === 'https://docs.example/lan-redirect') {
        respond(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: 'https://10.0.0.1/secret' } }))
        return
      }
      if (url.href === 'https://www.example.org/docs/latest/index.html') {
        respond(Object.assign(Readable.from([Buffer.from('<html><head><meta http-equiv="refresh" content="0; url=../2.0/index.html"></head></html>')]), {
          statusCode: 200, headers: { 'content-type': 'text/html' }
        }))
        return
      }
      const prefix = 'https://www.example.org/docs/2.0/'
      if (!url.href.startsWith(prefix)) {
        respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
        return
      }
      const rel = url.href.slice(prefix.length)
      if (rel === 'p3.html' && transient503) {
        transient503 = false
        respond(Object.assign(Readable.from([]), { statusCode: 503, headers: {} }))
        return
      }
      if (rel === 'searchindex.js') {
        respond(Object.assign(Readable.from([Buffer.from(`Search.setIndex({"docnames":${JSON.stringify(names)}})`)]), {
          statusCode: 200, headers: { etag: '"si-1"' }
        }))
        return
      }
      if (rel === 'index.html') {
        const links = '<a href="p1.html">P1</a>'
        respond(Object.assign(Readable.from([Buffer.from(`<html><head><title>Redirected Sphinx</title><script src="documentation_options.js"></script></head><body><div role="main"><h1>Home</h1>${links}<img src="_images/arch.png" alt="Arch"></div></body></html>`)]), {
          statusCode: 200, headers: { etag: '"idx-1"' }
        }))
        return
      }
      if (rel === '_images/arch.png') {
        respond(Object.assign(Readable.from([Buffer.from('png')]), { statusCode: 200, headers: { 'content-type': 'image/png' } }))
        return
      }
      const valid = rel === 'p19/index.html' || /^p(?:[1-9]|1[0-8])\.html$/.test(rel)
      if (!valid) {
        respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
        return
      }
      const body = opts.method === 'HEAD' ? [] : [Buffer.from(`<main><h1>Page ${rel}</h1><p>Content</p></main>`)]
      respond(Object.assign(Readable.from(body), { statusCode: 200, headers: { etag: `"${rel}"` } }))
    }
    return req
  })
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    db = new LibraryDatabase(path.join(root, 'library.db'), root)

    // Subpage/direct reads MUST still reject cross-host redirects & private LAN redirects.
    const directSrc = httpSiteSource('https://docs.example/')
    await assert.rejects(directSrc.read('index.html'), /范围/)
    await assert.rejects(directSrc.followEntryRedirect('https://10.0.0.1/secret'), /范围/)

    // Initial entry follows cross-host 302 + meta-refresh without mass HEAD probing and survives transient 503.
    const siteId = await importDocSite(directSrc, root, db, undefined, undefined, undefined, { lazyAssets: true })
    assert.equal(db.listSitePages(siteId).length, 20)
    assert.equal(db.listDocSites(siteId)[0].pendingAssetCount, 1)
    assert.equal(requests.filter(([m]) => m === 'HEAD').length, 0)
    assert.ok(requests.some(([m, u]) => m === 'GET' && u.endsWith('/p19/index.html')))
    assert.equal(transient503, false)

    // Resync re-follows the same redirects cleanly.
    await resyncDocSite(siteId, root, db)
    assert.equal(db.siteSnapshot(siteId).revision, 0)
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Docsite audit fixes: Docusaurus docsearch tag, generatedIndexPage, trailing-slash, and benign subpage discards', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-audit-docusaurus-'))
  fs.mkdirSync(path.join(root, 'files'))
  const https = (await import('node:https')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')
  const wrap = (title, tag, body, extra = '') =>
    `<html lang="en"><head><title>${title}</title><meta name="docsearch:docusaurus_tag" content="${tag}">${extra}</head><body>${body}</body></html>`
  const longCompliance = `<nav><a href="/">Home</a></nav><main><article><h1>Compliance FAQ</h1><p>${'Compliance information and legal policy details. '.repeat(8)}</p></article></main>`
  const routes = new Map([
    ['/', { code: 200, body: wrap('Landing', 'default', '<nav><a href="/ext-redirect">Ext</a><a href="/intro">Intro</a></nav><main><a href="/ext-redirect">Bad</a><a href="/intro">Start</a></main>') }],
    ['/ext-redirect', { code: 302, loc: 'https://other.example/docs' }],
    ['/intro', { code: 200, body: wrap('Intro', 'docs-default-2.0', '<aside><ul class="theme-doc-sidebar-menu"><li><a class="menu__link" href="/intro">Intro</a></li></ul></aside><main><article><h1>Intro</h1><p>Custom theme article without theme-doc-markdown</p></article></main>') }],
    ['/category/guides', { code: 200, body: wrap('Guides', 'docs-default-2.0', '<main><div class="generatedIndexPage_abc"><nav class="theme-doc-breadcrumbs">Home</nav><header><h1>Guides Index</h1></header><section><a href="/intro">Intro Card</a></section><footer><nav class="pagination-nav">Next</nav></footer></div></main>') }],
    ['/v8', { code: 200, body: wrap('V8', 'docs-default-2.0', '<main><article><div class="theme-doc-markdown"><h1>Preferred Body</h1></div><div><span>Outer chrome</span></div></article></main>') }],
    ['/legacy-dir/', { code: 200, body: wrap('Legacy Dir', 'docs-default-2.0', '<main><article><h1>Legacy Dir Page</h1></article></main>') }],
    ['/r/stub', { code: 200, body: wrap('Redirecting', 'docs-default-2.0', '', '<meta http-equiv="refresh" content="0; url=https://github.com/org/repo">') }],
    ['/compliance', { code: 200, body: `<html><head><title>Compliance FAQ</title></head><body>${longCompliance}</body></html>` }],
    ['/native-gone', { code: 308, loc: 'https://github.com/org/gone' }],
    ['/sitemap.xml', {
      code: 200,
      body: `<urlset>${[
        'https://pnpm-like.example/intro',
        'https://pnpm-like.example/category/guides',
        'https://pnpm-like.example/v8/',
        'https://pnpm-like.example/legacy-dir',
        'https://pnpm-like.example/r/stub',
        'https://pnpm-like.example/compliance',
        'https://pnpm-like.example/dead-link/',
        'https://pnpm-like.example/native-gone',
      ].map(u => `<url><loc>${u}</loc></url>`).join('')}</urlset>`
    }],
  ])
  t.mock.method(https, 'request', (url, opts, respond) => {
    const req = new EventEmitter()
    req.end = () => {
      if (url.pathname === '/legacy-dir') {
        respond(Object.assign(Readable.from([]), { statusCode: 301, headers: { location: 'http://pnpm-like.example/legacy-dir/' } }))
        return
      }
      const entry = routes.get(url.pathname)
      if (!entry) {
        respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
        return
      }
      if (entry.loc) {
        respond(Object.assign(Readable.from([]), { statusCode: entry.code, headers: { location: entry.loc } }))
        return
      }
      respond(Object.assign(Readable.from([Buffer.from(entry.body)]), {
        statusCode: entry.code, headers: { 'content-type': 'text/html', etag: `"${url.pathname}"` }
      }))
    }
    return req
  })
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite, resyncDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const id = await importDocSite(httpSiteSource('https://pnpm-like.example/'), root, db)
    const pages = db.listSitePages(id)
    assert.deepEqual(pages.map(p => p.path).sort(), ['category/guides', 'intro', 'legacy-dir', 'v8'])
    const v8Doc = fs.readFileSync(path.join(root, db.getDocument(pages.find(p => p.path === 'v8').id).filePath), 'utf8')
    assert.ok(v8Doc.includes('Preferred Body') && !v8Doc.includes('Outer chrome'))
    const catDoc = fs.readFileSync(path.join(root, db.getDocument(pages.find(p => p.path === 'category/guides').id).filePath), 'utf8')
    assert.ok(catDoc.includes('Guides Index') && !catDoc.includes('pagination-nav'))
    await resyncDocSite(id, root, db)
    assert.equal(db.siteSnapshot(id).revision, 0)
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Milestone 4: SQLite v7 -> v8 migration backs up DB, preserves tutor data, enforces session ownership, and backfills CJK bigrams', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-v8-mig-'))
  const dbPath = path.join(root, 'library.db')
  let db
  try {
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, format TEXT NOT NULL, file_path TEXT, file_hash TEXT,
        outline_md TEXT, last_scroll_pos REAL DEFAULT 0, last_pdf_page INTEGER NOT NULL DEFAULT 1,
        reading_percent INTEGER, is_favorite INTEGER NOT NULL DEFAULT 0, last_opened_at INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE, site_path TEXT, nav_order INTEGER,
        site_inputs TEXT, source_removed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE doc_sites (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, profile_id TEXT NOT NULL, source_root TEXT NOT NULL UNIQUE,
        revision INTEGER NOT NULL DEFAULT 0, display_title TEXT, is_favorite INTEGER NOT NULL DEFAULT 0,
        scope_key TEXT, lazy_assets INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE doc_chunks (
        id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL, page_number INTEGER, heading_path TEXT, content TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE doc_chunks_fts USING fts5(content, content='doc_chunks', content_rowid='rowid');
      CREATE TRIGGER doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
      END;
      CREATE TRIGGER doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TABLE chat_sessions (
        id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        document_version TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
        archived_at INTEGER, summary TEXT NOT NULL DEFAULT '', through_id TEXT
      );
      CREATE TABLE tutor_replays (session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE, payload TEXT NOT NULL);
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        role TEXT NOT NULL, content TEXT NOT NULL, quote_text TEXT, image_path TEXT,
        sources_json TEXT, created_at INTEGER NOT NULL, session_id TEXT REFERENCES chat_sessions(id) ON DELETE CASCADE,
        evidence_json TEXT, usage_json TEXT
      );
      INSERT INTO documents VALUES ('doc-1', '单文档', 'md', 'files/doc-1.md', 'h1', NULL, 0, 1, NULL, 0, NULL, 1, 1, NULL, NULL, NULL, NULL, 0);
      INSERT INTO doc_sites VALUES ('site-1', '旧站点', 'sphinx', 'https://old.example/', 0, NULL, 0, NULL, 0);
      INSERT INTO documents VALUES ('page-1', '检索设置', 'html', 'files/page-1.html', 'hp1', NULL, 0, 1, NULL, 0, NULL, 1, 1, 'site-1', 'search.html', 0, NULL, 0);
      INSERT INTO doc_chunks VALUES ('c-doc', 'doc-1', 0, NULL, '概述', '单文档中文语义检索内容');
      INSERT INTO doc_chunks VALUES ('c-page', 'page-1', 0, NULL, '快速开始 > 检索设置', '文档站检索支持中文二元切分索引');
      INSERT INTO chat_sessions VALUES ('s-1', 'doc-1', 'h1', '历史会话', 100, NULL, '历史摘要', 'm-2');
      INSERT INTO tutor_replays VALUES ('s-1', '{"key":"k1","messages":[],"evidence":[],"throughId":"m-2","mode":"retrieval","generation":1}');
      INSERT INTO chat_messages VALUES ('m-1', 'doc-1', 'user', '什么是切分', NULL, NULL, NULL, 10, 's-1', NULL, NULL);
      INSERT INTO chat_messages VALUES ('m-2', 'doc-1', 'assistant', '基于原文回答', NULL, NULL, NULL, 20, 's-1', '[]', NULL);
      PRAGMA user_version = 7;
    `)
    legacy.close()

    db = new LibraryDatabase(dbPath, root)
    const backups = fs.readdirSync(root).filter((f) => /^library\.backup-v7-\d+\.db$/.test(f))
    assert.equal(backups.length, 1, 'Expected atomic v7 backup before migrating to v8')
    const backupCheck = new DatabaseSync(path.join(root, backups[0]))
    assert.equal(backupCheck.prepare('PRAGMA user_version').get().user_version, 7)
    backupCheck.close()

    const verifyRaw = new DatabaseSync(dbPath)
    assert.equal(verifyRaw.prepare('PRAGMA user_version').get().user_version, 8)
    assert.equal(verifyRaw.prepare('PRAGMA foreign_key_check').all().length, 0)
    const bothHits = verifyRaw.prepare('SELECT dc.id FROM doc_chunks_fts f JOIN doc_chunks dc ON dc.rowid = f.rowid WHERE doc_chunks_fts MATCH ? ORDER BY dc.id').all('"文档" AND "检索"')
    assert.deepEqual(bothHits.map((r) => r.id), ['c-doc', 'c-page'])
    const pageHits = verifyRaw.prepare('SELECT dc.id FROM doc_chunks_fts f JOIN doc_chunks dc ON dc.rowid = f.rowid WHERE doc_chunks_fts MATCH ?').all('"二元" AND "切分"')
    assert.deepEqual(pageHits.map((r) => r.id), ['c-page'])
    assert.throws(() => verifyRaw.prepare('INSERT INTO chat_sessions (id, doc_id, site_id, document_version, updated_at) VALUES (?, NULL, NULL, ?, ?)').run('bad-1', '', 1))
    assert.throws(() => verifyRaw.prepare('INSERT INTO chat_sessions (id, doc_id, site_id, document_version, updated_at) VALUES (?, ?, ?, ?, ?)').run('bad-2', 'doc-1', 'site-1', '', 1))
    verifyRaw.close()

    const sessions = db.listChatSessions('doc-1')
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0].siteId, null)
    assert.equal(sessions[0].checkpoint.summary, '历史摘要')
    assert.equal(sessions[0].checkpoint.throughId, 'm-2')
    assert.equal(db.listChatMessages('s-1').length, 2)
    assert.equal(db.getTutorReplay('s-1').key, 'k1')
    assert.ok(db.searchSiteChunks('site-1', '二元切分索引', 5).some((c) => c.docId === 'page-1'))
  } finally {
    db?.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Milestone 4: searchSiteChunks strictly isolates versions, languages, removed pages, and pending placeholders', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-iso-'))
  const dbPath = path.join(root, 'library.db')
  const db = new LibraryDatabase(dbPath, root)
  try {
    const setupSite = (rootUrl, title, docPrefix) => {
      const pages = [
        { path: 'guide.html', title: `${title} Config` },
        { path: 'removed.html', title: `${title} Retired` },
        { path: 'pending.html', title: `${title} Pending` }
      ]
      const siteId = db.beginSite(rootUrl, title, 'docusaurus', pages, [], title, (_s, p) => `${docPrefix}:${p}`)
      const allPages = db.listSitePages(siteId)
      const byPath = new Map(allPages.map((p) => [p.path, p.id]))
      db.publishInitialPage(byPath.get('guide.html'), `files/${docPrefix}-g.html`, 'hg', [
        { chunkIndex: 0, pageNumber: null, headingPath: 'Configuration > Tokens', content: 'Use deployTokenStrategy for 多版本配置指南 isolation.' }
      ], `${title} Config`, { pageHash: '1', assets: {} })
      db.publishInitialPage(byPath.get('removed.html'), `files/${docPrefix}-r.html`, 'hr', [
        { chunkIndex: 0, pageNumber: null, headingPath: 'Legacy', content: 'Old deployTokenStrategy 多版本配置指南 removed page.' }
      ], `${title} Retired`, { pageHash: '2', assets: {} })
      // Leave pending.html with file_path = NULL and mark removed.html as source_removed = 1 via delta
      db.publishSiteDelta(siteId, 0, title, [], [byPath.get('removed.html')], () => [], () => {}, [], [])
      // Attach a note so removed.html stays as source_removed = 1 instead of being hard deleted
      const retiredSiteRoot = `${rootUrl}/retired-keep`
      return { siteId, byPath, retiredSiteRoot }
    }

    const v1 = setupSite('https://docs.example/v1/', 'v1', 'v1')
    const v2 = setupSite('https://docs.example/v2/', 'v2', 'v2')
    // Also explicitly test source_removed = 1 retention with note + unremoved active page on v1
    const v1ExtraSite = db.beginSite('https://docs.example/v1-zh/', 'v1-zh', 'docusaurus', [
      { path: 'active.html', title: '中文有效页' },
      { path: 'retired.html', title: '中文已删页' }
    ], [], 'zh', (_s, p) => `zh:${p}`)
    db.publishInitialPage('zh:active.html', 'files/zh-a.html', 'hza', [
      { chunkIndex: 0, pageNumber: null, headingPath: '权限', content: '中文文档站检索令牌 deployTokenStrategy 隔离测试。' }
    ], '中文有效页', { pageHash: '3', assets: {} })
    db.publishInitialPage('zh:retired.html', 'files/zh-r.html', 'hzr', [
      { chunkIndex: 0, pageNumber: null, headingPath: '旧权限', content: '已移除页面的 deployTokenStrategy 不得被检索返回。' }
    ], '中文已删页', { pageHash: '4', assets: {} })
    db.createNote({ docId: 'zh:retired.html', contentMd: 'keep retired page row' })
    db.publishSiteDelta(v1ExtraSite, 0, 'v1-zh', [], ['zh:retired.html'], () => [], () => {}, [], [])

    const v1Hits = db.searchSiteChunks(v1.siteId, 'deployTokenStrategy 多版本配置指南', 10)
    assert.deepEqual(v1Hits.map((h) => h.docId), ['v1:guide.html'])
    assert.equal(v1Hits[0].docTitle, 'v1 Config')

    const v2Hits = db.searchSiteChunks(v2.siteId, 'deployTokenStrategy 多版本配置指南', 10)
    assert.deepEqual(v2Hits.map((h) => h.docId), ['v2:guide.html'])

    const zhHits = db.searchSiteChunks(v1ExtraSite, '检索令牌 deployTokenStrategy 已移除页面', 10)
    assert.deepEqual(zhHits.map((h) => h.docId), ['zh:active.html'])

    // Mixed query with 18+ English identifiers must not starve Chinese bigrams
    const mixedQuery = 'const alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma 检索令牌'
    const mixedHits = db.searchSiteChunks(v1ExtraSite, mixedQuery, 5)
    assert.ok(mixedHits.some((h) => h.docId === 'zh:active.html'), 'Chinese bigrams must survive when preceded by many English tokens')
  } finally {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Milestone 4: Site TutorChat continues across pages, avoids cross-page chunk collision, skips TutorReplay, survives sync & deletion, and cleans captures on site delete', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-site-tutor-'))
  fs.mkdirSync(path.join(root, 'files'), { recursive: true })
  fs.mkdirSync(path.join(root, 'captures'), { recursive: true })
  const originalFetch = globalThis.fetch
  let db
  try {
    const { TutorChat } = await server.ssrLoadModule('/src/main/tutorChat.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const { buildTutorContext } = await server.ssrLoadModule('/src/main/tutorContext.ts')
    const { DEFAULT_PROMPTS } = await server.ssrLoadModule('/src/shared/defaultPrompts.ts')

    db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const navEntries = [
      { key: 1, parent: null, title: '指南', path: null, fragment: '' },
      { key: 2, parent: 1, title: null, path: 'a.html', fragment: '' },
      { key: 3, parent: 1, title: null, path: 'b.html', fragment: '' },
      { key: 4, parent: 1, title: '深入机制', path: 'c.html', fragment: '' }
    ]
    const pages = [
      { path: 'a.html', title: '页面 A · 快速上手' },
      { path: 'b.html', title: '页面 B · 运行机制' },
      { path: 'c.html', title: '页面 C · 权限沙箱' }
    ]
    const siteId = db.beginSite('https://site-tutor.example/', 'MoonBeam Docs', 'sphinx', pages, navEntries, null, (_s, p) => `doc-${p}`)
    db.publishInitialPage('doc-a.html', 'files/a.html', 'ha', [
      { chunkIndex: 0, pageNumber: null, headingPath: '入门 > 安装', content: '页面 A 第零段：安装主程序并配置本地仓库。' }
    ], '页面 A · 快速上手', { pageHash: 'ha', assets: {} })
    db.publishInitialPage('doc-b.html', 'files/b.html', 'hb', [
      { chunkIndex: 0, pageNumber: null, headingPath: '机制 > 状态流', content: '页面 B 第零段：主进程调度工作线程。' }
    ], '页面 B · 运行机制', { pageHash: 'hb', assets: {} })
    db.publishInitialPage('doc-c.html', 'files/c.html', 'hc', [
      { chunkIndex: 0, pageNumber: null, headingPath: '安全 > 沙箱策略', content: '页面 C 第零段：沙箱拦截私网与跨域越权访问 secretIsolationToken。' },
      { chunkIndex: 1, pageNumber: null, headingPath: '安全 > 审计补充', content: '页面 C 第一段：邻近补充说明审计日志格式与重试策略。' }
    ], '页面 C · 权限沙箱', { pageHash: 'hc', assets: {} })

    // Verify site deletion stats & capture cleanup won't disturb another doc
    const otherDoc = db.insertDocument({ id: 'keep-doc', title: '外部文档', format: 'md', filePath: 'files/keep.md', fileHash: 'hk' })
    fs.writeFileSync(path.join(root, 'captures', 'site-only.png'), 'site')
    fs.writeFileSync(path.join(root, 'captures', 'shared.png'), 'shared')
    db.createNote({ docId: otherDoc.id, imagePath: 'captures/shared.png', contentMd: 'external note' })

    const outbound = []
    let releaseDeferred
    let deferNext = false
    let nextReply = '根据页面 A 的说明 [原文 1]，先完成安装。'

    globalThis.fetch = async (_url, init) => {
      outbound.push(JSON.parse(init.body))
      if (deferNext) {
        await new Promise((resolve) => { releaseDeferred = resolve })
      }
      return new Response(
        'data: ' + JSON.stringify({ choices: [{ delta: { content: nextReply }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'
      )
    }

    const settings = {
      getRuntimeConfig: () => ({ baseUrl: 'http://localhost:4010/v1', model: 'fixture', apiKey: '', maxTokens: null }),
      getPublicSettings: () => ({ customPrompts: DEFAULT_PROMPTS })
    }
    const tutor = new TutorChat(db, new LlmGateway(settings, root), settings)
    const session = db.createChatSession(siteId, 'site')
    assert.equal(session.docId, null)
    assert.equal(session.siteId, siteId)

    // Turn 1 on Page A with quote + screenshot
    const t1Events = []
    await tutor.start({
      requestId: 'r1',
      sessionId: session.id,
      question: '安装步骤是什么？',
      activeDocId: 'doc-a.html',
      currentChunkIndex: 0,
      quoteText: '安装主程序并配置',
      imagePath: 'captures/site-only.png',
      includeFullText: true,
      enableWebSearch: false
    }, (ev) => t1Events.push(ev))
    assert.equal(t1Events.at(-1).type, 'done')
    assert.ok(outbound[0].messages[0].content.includes('目录路径：指南 > 页面 A · 快速上手'))
    const turn1UserText = Array.isArray(outbound[0].messages.at(-1).content)
      ? outbound[0].messages.at(-1).content.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
      : outbound[0].messages.at(-1).content
    assert.ok(turn1UserText.includes('本轮选区：\n安装主程序并配置'))

    // Turn 2 on Page B referencing Page C (both chunkIndex === 0 must not collide!)
    nextReply = '结合页面 B [原文 1] 与页面 C [原文 2]（及 [原文 3]），权限由沙箱隔离策略强制执行。'
    const t2Events = []
    await tutor.start({
      requestId: 'r2',
      sessionId: session.id,
      question: '它与 secretIsolationToken 沙箱策略怎么配合？',
      activeDocId: 'doc-b.html',
      currentChunkIndex: 0,
      includeFullText: true,
      enableWebSearch: false
    }, (ev) => t2Events.push(ev))
    assert.equal(t2Events.at(-1).type, 'done')
    assert.equal(db.getTutorReplay(session.id), null, 'Site chat must never write tutor_replays')

    const turn2UserContent = outbound[1].messages.at(-1).content
    assert.ok(turn2UserContent.includes('[原文 1] 页面 B · 运行机制'))
    assert.match(turn2UserContent, /\[原文 \d+\] 页面 C · 权限沙箱 · 安全 > 沙箱策略/)
    assert.match(turn2UserContent, /\[原文 \d+\] 页面 C · 权限沙箱 · 安全 > 审计补充/)

    const msgsAfter2 = db.listChatMessages(session.id)
    assert.equal(msgsAfter2.length, 4)
    assert.equal(msgsAfter2[0].docId, 'doc-a.html')
    assert.equal(msgsAfter2[0].docTitle, '页面 A · 快速上手')
    assert.equal(msgsAfter2[2].docId, 'doc-b.html')
    assert.equal(msgsAfter2[2].docTitle, '页面 B · 运行机制')
    const t2Evidence = msgsAfter2[3].evidence
    assert.equal(new Set(t2Evidence.map((e) => e.index)).size, t2Evidence.length)
    assert.ok(t2Evidence.some((e) => e.index === 1 && e.docId === 'doc-b.html' && e.chunkIndex === 0))
    const c0 = t2Evidence.find((e) => e.docId === 'doc-c.html' && e.chunkIndex === 0)
    const c1 = t2Evidence.find((e) => e.docId === 'doc-c.html' && e.chunkIndex === 1)
    assert.ok(c0 && c0.index > 1 && c0.docTitle === '页面 C · 权限沙箱' && c0.excerpt.includes('secretIsolationToken') && c0.siteRevision === 0)
    assert.ok(c1 && c1.index > 1 && c1.index !== c0.index)

    // Reject mismatched activeDocId belonging to another document
    const mismatchEvents = []
    await tutor.start({
      requestId: 'r-bad',
      sessionId: session.id,
      question: '越界页',
      activeDocId: otherDoc.id,
      includeFullText: true,
      enableWebSearch: false
    }, (ev) => mismatchEvents.push(ev))
    assert.equal(mismatchEvents.at(-1).type, 'error')

    // Turn 3 starts on A, while in-flight run incremental sync removing C & updating revision -> no transaction held, snapshot stays at revision 0
    deferNext = true
    nextReply = '流式期间即使页面 C 被同步移除，本轮仍完成于 [原文 1]。'
    const t3Events = []
    const t3Promise = tutor.start({
      requestId: 'r3',
      sessionId: session.id,
      question: '总结 secretIsolationToken 并看 A 页',
      activeDocId: 'doc-a.html',
      currentChunkIndex: 0,
      includeFullText: true,
      enableWebSearch: false
    }, (ev) => t3Events.push(ev))

    // Wait until fetch is reached, then mutate DB cleanly outside lock (proves TutorChat isn't holding a SQLite transaction)
    while (!releaseDeferred) await new Promise((r) => setTimeout(r, 10))
    db.publishSiteDelta(siteId, 0, 'MoonBeam Docs v2', [
      { id: 'doc-b.html', path: 'b.html', order: 1, title: '页面 B（新版）', inputs: { pageHash: 'hb2', assets: {} }, content: { filePath: 'files/b.html', hash: 'hb2' } }
    ], ['doc-c.html'], () => [{ chunkIndex: 0, pageNumber: null, headingPath: '机制', content: '页面 B 新版说明。' }], () => {}, [], navEntries.slice(0, 3))
    deferNext = false
    releaseDeferred()
    await t3Promise
    assert.equal(t3Events.at(-1).type, 'done')

    // Turn 2's history and evidence excerpts remain readable even though doc-c.html was deleted from documents
    const t2MsgAfterDelete = db.listChatMessages(session.id).find((m) => m.role === 'assistant' && m.evidence.some((e) => e.docTitle === '页面 C · 权限沙箱'))
    assert.ok(t2MsgAfterDelete.evidence.some((e) => e.excerpt.includes('secretIsolationToken') && e.siteRevision === 0))

    // Asking after sync on remaining page keeps session writable (never becomes read-only)
    nextReply = '同步后可继续追问 [原文 1]。'
    const t4Events = []
    await tutor.start({
      requestId: 'r4',
      sessionId: session.id,
      question: '新版页面 B 说了什么？',
      activeDocId: 'doc-b.html',
      includeFullText: true,
      enableWebSearch: false
    }, (ev) => t4Events.push(ev))
    assert.equal(t4Events.at(-1).type, 'done')
    assert.equal(db.getChatSession(session.id).archivedAt, null)

    // Verify centered truncation around currentChunkIndex preserves viewport center + site retrieval
    const longChunks = Array.from({ length: 30 }, (_, idx) => ({
      id: `lc-${idx}`,
      docId: 'doc-long',
      chunkIndex: idx,
      pageNumber: null,
      headingPath: `Section ${idx}`,
      content: `block${idx}_token ` + 'detail '.repeat(60)
    }))
    const windowed = buildTutorContext({
      title: 'Long',
      instruction: 'Ask concisely.',
      chunks: [],
      history: [],
      includeFullText: true,
      inputBudget: 2400,
      checkpoint: { summary: '', throughId: null },
      question: 'Explain block 22 and cross-page C',
      currentChunkIndex: 22,
      retrieve: () => [],
      site: {
        title: 'Site',
        revision: 0,
        activeDocId: 'doc-long',
        activeDocTitle: 'Long Page',
        breadcrumb: ['Guide', 'Long Page'],
        neighbors: { previous: null, next: null },
        currentPageChunks: longChunks,
        allowCurrentPageFullText: true,
        siteRetrieve: () => [{
          id: 'c-cross', docId: 'doc-cross', chunkIndex: 0, pageNumber: null,
          headingPath: 'Cross', content: 'cross_page_hit content', docTitle: 'Cross Page'
        }],
        docNeighbors: () => []
      }
    })
    assert.ok(windowed.evidence.some((e) => e.docId === 'doc-long' && e.chunkIndex === 22))
    assert.ok(!windowed.evidence.some((e) => e.docId === 'doc-long' && e.chunkIndex === 0))
    assert.ok(windowed.evidence.some((e) => e.docId === 'doc-cross' && e.chunkIndex === 0))

    // Delete site -> counts site session accurately & removes unreferenced site-only screenshot while keeping shared.png
    const delSummary = db.getSiteDeleteSummary(siteId)
    assert.equal(delSummary.sessions, 1)
    db.deleteSite(siteId)
    assert.equal(db.getChatSession(session.id), null)
    assert.equal(fs.existsSync(path.join(root, 'captures', 'site-only.png')), false)
    assert.equal(fs.existsSync(path.join(root, 'captures', 'shared.png')), true)
  } finally {
    globalThis.fetch = originalFetch
    db?.close()
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
test('Milestone 4: Evidence locator resolves heading-scoped and cross-block excerpts, rejects ambiguity, and UI wiring preserves site sessions', async () => {
  const linkedom = await import('linkedom')
  const originalDomParser = globalThis.DOMParser
  globalThis.DOMParser = linkedom.DOMParser
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { locateEvidenceInSections } = await server.ssrLoadModule('/src/renderer/src/engine/evidenceLocator.ts')
    const repeated = 'Configuration defaults depend on the active profile settings and runtime policy.'
    const sections = [
      {
        index: 0,
        html: `<h1 data-block-index="0">Guide</h1><h2 data-block-index="1">Auth</h2><p data-block-index="2">${repeated}</p>`,
        minBlockIndex: 0, maxBlockIndex: 2, headingIds: [], charCount: 100, elementCount: 3, hasHeavyBlock: false
      },
      {
        index: 1,
        html: `<h2 data-block-index="3">Storage</h2><p data-block-index="4">${repeated}</p><p data-block-index="5">Config:</p><p data-block-index="6">Set mode to strict inside settings.json to harden sandbox validation.</p>`,
        minBlockIndex: 3, maxBlockIndex: 6, headingIds: [], charCount: 150, elementCount: 4, hasHeavyBlock: false
      },
      {
        index: 2,
        html: `<h2 data-block-index="7">Dup</h2><p data-block-index="8">Identical ambiguous warning text displayed twice in same section.</p><p data-block-index="9">Identical ambiguous warning text displayed twice in same section.</p>`,
        minBlockIndex: 7, maxBlockIndex: 9, headingIds: [], charCount: 140, elementCount: 3, hasHeavyBlock: false
      }
    ]

    // Heading-scoped disambiguation works across sections
    assert.deepEqual(locateEvidenceInSections(sections, {
      index: 1, chunkIndex: 0, pageNumber: null, label: 'Doc · Guide > Auth',
      headingPath: 'Guide > Auth', excerpt: repeated
    }), { secIdx: 0, blockIndex: 2 })
    assert.deepEqual(locateEvidenceInSections(sections, {
      index: 2, chunkIndex: 0, pageNumber: null, label: 'Doc · Guide > Storage',
      headingPath: 'Guide > Storage', excerpt: repeated
    }), { secIdx: 1, blockIndex: 4 })

    // Cross-block excerpt spanning `<p>Config:</p>\n\n<p>Set mode...</p>`
    assert.deepEqual(locateEvidenceInSections(sections, {
      index: 3, chunkIndex: 1, pageNumber: null, label: 'Doc · Guide > Storage',
      headingPath: 'Guide > Storage', excerpt: 'Config:\n\nSet mode to strict inside settings.json to harden sandbox validation.'
    }), { secIdx: 1, blockIndex: 5 })

    // Ambiguous duplicates under same heading return null instead of picking wrong block
    assert.equal(locateEvidenceInSections(sections, {
      index: 4, chunkIndex: 2, pageNumber: null, label: 'Doc · Guide > Dup',
      headingPath: 'Guide > Dup', excerpt: 'Identical ambiguous warning text displayed twice in same section.'
    }), null)

    // Non-matching updated excerpt returns null
    assert.equal(locateEvidenceInSections(sections, {
      index: 5, chunkIndex: 0, pageNumber: null, label: 'Doc · Guide > Auth',
      headingPath: 'Guide > Auth', excerpt: 'Completely rewritten paragraph absent from page.'
    }), null)

    const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
    const drawerSrc = fs.readFileSync(path.resolve('src/renderer/src/components/RightDrawer.tsx'), 'utf8')
    const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
    assert.ok(appSrc.includes('key={activeDoc.siteId ? `site:${activeDoc.siteId}` : activeDoc.id}'))
    assert.ok(appSrc.includes('onJumpToEvidence={handleJumpToEvidence}'))
    assert.ok(drawerSrc.includes("const scopeOwner: ShelfOwner = isSiteMode ? 'site' : 'document'"))
    assert.ok(drawerSrc.includes('activeDocId: snapshotDocId') && drawerSrc.includes('currentChunkIndex: snapshotChunkIndex'))
    assert.ok(flowSrc.includes('computeViewportChunkIndex') && flowSrc.includes('locateEvidenceInSections'))
  } finally {
    if (originalDomParser === undefined) delete globalThis.DOMParser
    else globalThis.DOMParser = originalDomParser
    await server.close()
  }
})


test('DocSite UX refinements: paper footer nav, site search box, inline clickable citations, user-only origin badge, and fallback reset', async () => {
  const flowSource = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/components/FlowReader.tsx'), 'utf8')
  assert.ok(flowSource.includes('flow-site-footer'), 'FlowReader should render paper-bottom site prev/next navigation')
  assert.ok(flowSource.includes('siteNeighbors?.previous') || flowSource.includes('siteNeighbors.previous'))

  const navSource = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/components/SiteNavigation.tsx'), 'utf8')
  assert.ok(navSource.includes('site-search-input'), 'SiteNavigation should render a full-site search box')
  assert.ok(navSource.includes('searchSiteChunks'), 'SiteNavigation should query searchSiteChunks')

  const mdSource = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/components/MarkdownView.tsx'), 'utf8')
  assert.ok(mdSource.includes('tutor-inline-cite') && mdSource.includes('data-cite-index'), 'MarkdownView should render clickable inline [原文 N] tags')

  const drawerSource = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/components/RightDrawer.tsx'), 'utf8')
  assert.ok(drawerSource.includes("msg.role === 'user' && msg.docTitle"), 'Origin badge should only appear on user messages')
  assert.ok(drawerSource.includes('delete next[fallbackKey]'), 'Successful jump should clear stale evidence fallback state')
})

test('Docsite hardening: DOCTYPE SVGs, Sphinx dirhtml redirects, bot gates, Docusaurus off-branch isolation, Sphinx cross-page tree, and card/icon normalization', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-hardening-'))
  fs.mkdirSync(path.join(temp, 'files'))
  const https = (await import('node:https')).default
  const { Readable } = await import('node:stream'), { EventEmitter } = await import('node:events')

  const svgWithDoctype = Buffer.from(
    '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<!-- comment --><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>'
  )

  const routes = new Map([
    // 1. Jinja-like dirhtml site with out-of-scope 302 on .html probe
    ['https://jinja.example/en/stable/', { status: 200, type: 'text/html', body: `<html><head><title>Jinja</title><script src="_static/documentation_options.js"></script></head><body><div role="main"><h1>Jinja</h1><ul><li class="toctree-l1"><a href="api/">API</a></li></ul></div></body></html>` }],
    ['https://jinja.example/en/stable/index.html', { status: 200, type: 'text/html', body: `<html><head><title>Jinja</title><script src="_static/documentation_options.js"></script></head><body><div role="main"><h1>Jinja</h1><ul><li class="toctree-l1"><a href="api/">API</a></li></ul></div></body></html>` }],
    ['https://jinja.example/en/stable/searchindex.js', { status: 200, type: 'application/javascript', body: 'Search.setIndex({"docnames":["index","api","tricks"]})' }],
    ['https://jinja.example/en/stable/api.html', { status: 302, location: 'https://jinja.example/en/3.1.x/en/stable/api.html' }],
    ['https://jinja.example/en/stable/tricks.html', { status: 302, location: 'https://jinja.example/en/3.1.x/en/stable/tricks.html' }],
    ['https://jinja.example/en/stable/api/index.html', { status: 200, type: 'text/html', body: '<html><head><title>API</title></head><body><div role="main"><h1>API</h1><p><img src="../_images/logo.svg" alt="Logo"></p></div></body></html>' }],
    ['https://jinja.example/en/stable/tricks/index.html', { status: 200, type: 'text/html', body: '<html><head><title>Tricks</title></head><body><div role="main"><h1>Tricks</h1><p>Body</p></div></body></html>' }],
    ['https://jinja.example/en/stable/_images/logo.svg', { status: 200, type: 'image/svg+xml', body: svgWithDoctype }],

    // 2. Requests-like dirhtml site where .html 302s in-scope to clean /
    ['https://req.example/en/latest/index.html', { status: 200, type: 'text/html', body: `<html><head><title>Req</title><script src="_static/documentation_options.js"></script></head><body><div role="main"><h1>Req</h1><ul><li class="toctree-l1"><a href="user/install/">Install</a></li></ul></div></body></html>` }],
    ['https://req.example/en/latest/searchindex.js', { status: 200, type: 'application/javascript', body: 'Search.setIndex({"docnames":["index","user/install"]})' }],
    ['https://req.example/en/latest/user/install.html', { status: 302, location: 'https://req.example/en/latest/user/install/' }],
    ['https://req.example/en/latest/user/install/', { status: 200, type: 'text/html', body: '<html><head><title>Install</title></head><body><div role="main"><h1>Install</h1><p>pip install</p></div></body></html>' }],

    // 3. PyData-like custom landing Sphinx site with subpage main toctree + autosummary + cards + hover/theme icons
    ['https://pydata.example/', { status: 200, type: 'text/html', body: `<html><head><title>PyData</title><script src="_static/documentation_options.js"></script></head><body><nav><a href="user/index.html">User Guide</a><a href="api/index.html">API</a></nav><main><h1>PyData</h1><p>Welcome</p><div class="doc-card-grid"><div class="doc-card"><strong>Local</strong><span>Sensors connect directly.</span></div><a class="doc-card" href="user/index.html"><strong>SDK <small>2.0</small></strong><span>Read tactile frames.</span></a></div><p><img class="only-light" src="_images/logo.svg" alt="L"><img class="only-dark" src="_images/logo.svg" alt="D"></p><div><img class="iconDefault_a" src="_images/logo.svg" alt="I"><img class="iconHover_b" src="_images/logo.svg" alt="H"></div></main></body></html>` }],
    ['https://pydata.example/index.html', { status: 200, type: 'text/html', body: `<html><head><title>PyData</title><script src="_static/documentation_options.js"></script></head><body><nav><a href="user/index.html">User Guide</a><a href="api/index.html">API</a></nav><main><h1>PyData</h1><p>Welcome</p><div class="doc-card-grid"><div class="doc-card"><strong>Local</strong><span>Sensors connect directly.</span></div><a class="doc-card" href="user/index.html"><strong>SDK <small>2.0</small></strong><span>Read tactile frames.</span></a></div><p><img class="only-light" src="_images/logo.svg" alt="L"><img class="only-dark" src="_images/logo.svg" alt="D"></p><div><img class="iconDefault_a" src="_images/logo.svg" alt="I"><img class="iconHover_b" src="_images/logo.svg" alt="H"></div></main></body></html>` }],
    ['https://pydata.example/searchindex.js', { status: 200, type: 'application/javascript', body: 'Search.setIndex({"docnames":["index","user/index","user/start","api/index","api/fn","orphan/cmd-a.1","orphan/cmd-b.1"]})' }],
    ['https://pydata.example/user/index.html', { status: 200, type: 'text/html', body: '<html><head><title>User Guide</title></head><body><main><h1>User Guide</h1><ul><li class="toctree-l1"><a href="start.html">Getting Started</a></li></ul></main></body></html>' }],
    ['https://pydata.example/user/start.html', { status: 200, type: 'text/html', body: '<html><head><title>Getting Started</title></head><body><main><h1>Getting Started</h1><pre><code>npm run dev</code><button aria-label="Copy code">Copy</button></pre></main></body></html>' }],
    ['https://pydata.example/api/index.html', { status: 200, type: 'text/html', body: '<html><head><title>API</title></head><body><main><h1>API</h1><table class="autosummary"><tr><td><a href="fn.html">pkg.fn</a></td><td>Run fn</td></tr></table></main></body></html>' }],
    ['https://pydata.example/api/fn.html', { status: 200, type: 'text/html', body: '<html><head><title>pkg.fn</title></head><body><main><h1>pkg.fn</h1><p>Docs</p></main></body></html>' }],
    ['https://pydata.example/orphan/cmd-a.1.html', { status: 200, type: 'text/html', body: '<html><head><title>cmd-a</title></head><body><main><h1>NAME</h1><p>cmd-a</p></main></body></html>' }],
    ['https://pydata.example/orphan/cmd-b.1.html', { status: 200, type: 'text/html', body: '<html><head><title>cmd-b</title></head><body><main><h1>NAME</h1><p>cmd-b</p></main></body></html>' }],
    ['https://pydata.example/_images/logo.svg', { status: 200, type: 'image/svg+xml', body: svgWithDoctype }],

    // 4. Bot challenge interstitial
    ['https://bot.example/index.html', { status: 200, type: 'text/html', body: '<html><head><title>Making sure you&#39;re not a bot!</title><link rel="stylesheet" href="/.within.website/x/xess.min.css"></head><body><p>Challenge</p></body></html>' }],
    ['https://cfbot.example/index.html', { status: 429, cfMitigated: 'challenge', type: 'text/html', body: '<html><head><title>Just a moment...</title></head></html>' }],

    // 5. Docusaurus with off-branch sidebar link & static SSR non-article page
    ['https://remo.example/docs/', { status: 200, type: 'text/html', body: `<html><head><title>Docs</title><meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en"><meta name="docusaurus_tag" content="docs-default-current"><link rel="canonical" href="https://remo.example/docs/"></head><body><aside><ul class="theme-doc-sidebar-menu"><li><a class="menu__link" href="/docs/">Intro</a></li><li><a class="menu__link" href="/templates">Templates</a></li></ul></aside><article><div class="theme-doc-markdown"><h1>Intro</h1><p>Docs home</p></div></article></body></html>` }],
    ['https://remo.example/docs/index.html', { status: 200, type: 'text/html', body: `<html><head><title>Docs</title><meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en"><meta name="docusaurus_tag" content="docs-default-current"><link rel="canonical" href="https://remo.example/docs/"></head><body><aside><ul class="theme-doc-sidebar-menu"><li><a class="menu__link" href="/docs/">Intro</a></li><li><a class="menu__link" href="/templates">Templates</a></li></ul></aside><article><div class="theme-doc-markdown"><h1>Intro</h1><p>Docs home</p></div></article></body></html>` }],
    ['https://remo.example/templates', { status: 200, type: 'text/html', body: `<html><head><title>Templates</title><meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en"><meta name="docusaurus_tag" content="docs-templates-current"></head><body><article><div class="theme-doc-markdown"><h1>Templates</h1></div></article></body></html>` }],
    ['https://remo.example/sitemap.xml', { status: 200, type: 'text/xml', body: '<urlset><url><loc>https://remo.example/docs/</loc></url><url><loc>https://remo.example/docs/landing</loc></url><url><loc>https://remo.example/about</loc></url></urlset>' }],
    ['https://remo.example/docs/landing', { status: 200, type: 'text/html', body: `<html><head><title>Landing</title><meta name="generator" content="Docusaurus v3"><meta name="docusaurus_locale" content="en"><meta name="docusaurus_tag" content="docs-default-current"></head><body><main><h1>Landing Hero</h1><p>${'SSR landing content without article wrapper. '.repeat(10)}</p></main></body></html>` }],
    ['https://remo.example/about', { status: 200, type: 'text/html', body: '<html><head><title>About</title></head><body><main>About page</main></body></html>' }],
  ])

  t.mock.method(https, 'request', (url, opts, respond) => {
    const req = new EventEmitter()
    req.end = () => {
      const entry = routes.get(url.href)
      if (!entry) {
        respond(Object.assign(Readable.from([]), { statusCode: 404, headers: {} }))
        return
      }
      if (entry.status === 302) {
        respond(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: entry.location } }))
        return
      }
      respond(Object.assign(Readable.from(opts.method === 'HEAD' ? [] : [Buffer.from(entry.body)]), {
        statusCode: entry.status,
        headers: {
          'content-type': entry.type,
          ...(entry.cfMitigated ? { 'cf-mitigated': entry.cfMitigated } : {}),
        }
      }))
    }
    return req
  })

  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { imageExtension, detectImageMime } = await vite.ssrLoadModule('/src/main/sites/siteImage.ts')
    const { httpSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    const { importDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    db = new LibraryDatabase(path.join(temp, 'library.db'), temp)

    assert.equal(imageExtension('image/svg+xml', svgWithDoctype), '.svg')
    assert.equal(detectImageMime(svgWithDoctype), 'image/svg+xml')

    // 1. Jinja dirhtml out-of-scope fallback + DOCTYPE SVG stored cleanly
    const jinjaId = await importDocSite(httpSiteSource('https://jinja.example/en/stable/'), temp, db)
    assert.deepEqual(db.listSitePages(jinjaId).map(p => p.path), ['index.html', 'api/index.html', 'tricks/index.html'])
    const jinjaApiHtml = fs.readFileSync(path.join(temp, db.getDocument(db.listSitePages(jinjaId)[1].id).filePath), 'utf8')
    assert.match(jinjaApiHtml, /moonbeam-asset:\/\/files\/.*\.svg/)

    // 2. Requests dirhtml redirect probe resolution
    const reqId = await importDocSite(httpSiteSource('https://req.example/en/latest/'), temp, db)
    assert.deepEqual(db.listSitePages(reqId).map(p => p.path), ['index.html', 'user/install/index.html'])
    assert.equal(db.siteNavChildren(reqId, null)[1].docId, db.listSitePages(reqId)[1].id)

    // 3. PyData custom Sphinx landing + autosummary + folder-grouped orphans + card/icon sanitization
    const pydataId = await importDocSite(httpSiteSource('https://pydata.example/'), temp, db)
    const pdRoots = db.siteNavChildren(pydataId, null)
    const orphanRoot = pdRoots.find(r => r.title === 'orphan')
    assert.equal(orphanRoot?.children, true)
    assert.deepEqual(db.siteNavChildren(pydataId, orphanRoot.key).map(c => c.title), ['cmd-a.1', 'cmd-b.1'])
    const userRoot = pdRoots.find(r => r.title === 'User Guide')
    assert.deepEqual(db.siteNavChildren(pydataId, userRoot.key).map(c => c.title), ['Getting Started'])
    const startHtml = fs.readFileSync(path.join(temp, db.getDocument(db.listSitePages(pydataId).find(p => p.path === 'user/start.html').id).filePath), 'utf8')
    assert.ok(!startHtml.includes('devCopy') && startHtml.includes('npm run dev'))
    const apiRoot = pdRoots.find(r => r.title === 'API')
    assert.deepEqual(db.siteNavChildren(pydataId, apiRoot.key).map(c => c.title), ['pkg.fn'])

    const pdHomeHtml = fs.readFileSync(path.join(temp, db.getDocument(db.listSitePages(pydataId)[0].id).filePath), 'utf8')
    assert.ok(pdHomeHtml.includes('<strong>Local</strong> — <span>Sensors connect directly.</span>'))
    assert.ok(pdHomeHtml.includes('<strong>SDK <small>2.0</small></strong> — <span>Read tactile frames.</span>'))
    assert.ok(pdHomeHtml.includes('class="mb-card"'))
    assert.ok(pdHomeHtml.includes('class="mb-only-light"') && pdHomeHtml.includes('class="mb-only-dark"'))
    assert.equal((pdHomeHtml.match(/alt="[IH]"/g) ?? []).length, 1, 'duplicate hover icon should be dropped')

    // 4. Bot challenge interstitial & cf-mitigated immediate stop
    await assert.rejects(importDocSite(httpSiteSource('https://bot.example/'), temp, db), /反爬或人机验证/)
    await assert.rejects(importDocSite(httpSiteSource('https://cfbot.example/'), temp, db), /反爬或人机验证/)

    // 5. Docusaurus off-branch sidebar /templates does NOT widen /docs/ up to /; SSR landing skips renderPage
    let rendered = 0
    const remoId = await importDocSite(httpSiteSource('https://remo.example/docs/'), temp, db, undefined, undefined, undefined, {
      renderPage: async () => { rendered++; return { finalUrl: '', html: '' } }
    })
    assert.deepEqual(db.listSitePages(remoId).map(p => p.path), ['index.html', 'landing'])
    assert.equal(rendered, 0, 'non-empty Docusaurus SSR landing should not trigger Chromium renderPage')
    assert.ok(fs.readFileSync(path.join(temp, db.getDocument(db.listSitePages(remoId)[1].id).filePath), 'utf8').includes('Landing Hero'))
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Main-process systemFetch routes remote requests through Electron net (system proxy), tracks HEAD redirect URLs, and bypasses loopback', async () => {
  const { setElectronNet, systemFetch } = await importTypeScript('../src/main/netFetch.ts')

  const originalFetch = globalThis.fetch
  let globalFetchCalls = 0
  globalThis.fetch = async () => {
    globalFetchCalls += 1
    return new Response('{}', { status: 200 })
  }

  const createMockNet = () => {
    const netFetchCalls = []
    const requestCalls = []
    const mockNet = {
      fetch: async (input, init) => {
        netFetchCalls.push({ input, init })
        return new Response('proxied', { status: 200 })
      },
      request: (options) => {
        const listeners = {}
        const emit = (event, ...args) => {
          for (const listener of listeners[event] ?? []) listener(...args)
        }
        const reqRecord = { options, headers: {}, followedRedirects: 0, aborted: false, ended: false }
        requestCalls.push(reqRecord)
        const req = {
          setHeader(name, value) { reqRecord.headers[name] = value },
          on(event, listener) { (listeners[event] ??= []).push(listener); return req },
          followRedirect() {
            reqRecord.followedRedirects += 1
            queueMicrotask(() => {
              const resListeners = {}
              const res = {
                statusCode: 200,
                headers: { 'content-type': 'application/json', 'x-multi': ['a', 'b'] },
                on(event, listener) { (resListeners[event] ??= []).push(listener); return res }
              }
              emit('response', res)
              queueMicrotask(() => {
                for (const listener of resListeners.end ?? []) listener()
              })
            })
          },
          abort() {
            reqRecord.aborted = true
            emit('abort')
          },
          end() {
            reqRecord.ended = true
            if (!reqRecord.noRedirect) {
              queueMicrotask(() =>
                emit('redirect', 302, 'HEAD', 'https://github.com/yelle233/MoonBeam/releases/tag/v1.0.6')
              )
            }
          }
        }
        req._record = reqRecord
        req._emit = emit
        return req
      }
    }
    return { mockNet, netFetchCalls, requestCalls }
  }

  try {
    // 1. With no Electron net registered, everything falls back to globalThis.fetch
    setElectronNet(null)
    globalFetchCalls = 0
    const fallbackResp = await systemFetch('https://example.com/remote')
    assert.equal(fallbackResp.status, 200)
    assert.equal(globalFetchCalls, 1)

    const { mockNet, netFetchCalls, requestCalls } = createMockNet()
    setElectronNet(mockNet)

    // 2. Remote GET/POST route through Electron net with bypassCustomProtocolHandlers
    globalFetchCalls = 0
    await systemFetch('https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json')
    assert.equal(netFetchCalls.length, 1)
    assert.equal(netFetchCalls[0].init?.bypassCustomProtocolHandlers, true)
    assert.equal(globalFetchCalls, 0)

    await systemFetch('https://api.github.com/repos/yelle233/MoonBeam/releases/latest', { method: 'POST' })
    assert.equal(netFetchCalls.length, 2)
    assert.equal(netFetchCalls[1].init?.bypassCustomProtocolHandlers, true)
    assert.equal(globalFetchCalls, 0)

    // 3. Loopback URLs bypass Electron net entirely
    for (const loopback of [
      'http://localhost:11434/v1/models',
      'http://127.0.0.1:1234/v1/chat/completions',
      'http://[::1]:8080/search',
      'http://ollama.localhost:11434/v1/models'
    ]) {
      const before = netFetchCalls.length
      const globalBefore = globalFetchCalls
      await systemFetch(loopback)
      assert.equal(netFetchCalls.length, before, `${loopback} must not use Electron net`)
      assert.equal(globalFetchCalls, globalBefore + 1, `${loopback} must use globalThis.fetch`)
    }

    // 4. HEAD requests use net.request, follow redirects synchronously, track final URL
    const headResp = await systemFetch('https://github.com/yelle233/MoonBeam/releases/latest', { method: 'HEAD' })
    assert.equal(requestCalls.length, 1)
    assert.equal(requestCalls[0].options.method, 'HEAD')
    assert.equal(requestCalls[0].options.redirect, 'manual')
    assert.equal(requestCalls[0].followedRedirects, 1)
    assert.equal(requestCalls[0].ended, true)
    assert.equal(headResp.status, 200)
    assert.equal(headResp.url, 'https://github.com/yelle233/MoonBeam/releases/tag/v1.0.6')
    assert.equal(headResp.headers.get('content-type'), 'application/json')
    assert.ok(netFetchCalls.every((c) => c.init?.method !== 'HEAD'), 'HEAD must not go through net.fetch')

    // 5. AbortSignal aborts in-flight HEAD via req.abort() and rejects cleanly
    const { mockNet: mockNet2, requestCalls: requestCalls2 } = createMockNet()
    setElectronNet(mockNet2)
    // Override: make request never redirect or respond
    const origRequest = mockNet2.request
    mockNet2.request = (options) => {
      const req = origRequest(options)
      req._record.noRedirect = true
      return req
    }
    const controller = new AbortController()
    const pending = systemFetch('https://github.com/yelle233/MoonBeam/releases/latest', {
      method: 'HEAD',
      signal: controller.signal
    })
    controller.abort()
    await assert.rejects(pending, (err) => err?.name === 'AbortError' || /abort/i.test(err?.message ?? ''))
    assert.equal(requestCalls2[0].aborted, true)
  } finally {
    setElectronNet(null)
    globalThis.fetch = originalFetch
  }

  const indexSrc = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8')
  assert.ok(indexSrc.includes('setElectronNet(net)'), 'src/main/index.ts should register Electron net')
  for (const file of ['src/main/pluginManager.ts', 'src/main/updater.ts', 'src/main/llm.ts', 'src/main/search.ts']) {
    const src = fs.readFileSync(path.resolve(file), 'utf8')
    assert.ok(src.includes('systemFetch'), `${file} should import/use systemFetch`)
    assert.ok(!src.includes('await fetch('), `${file} should have zero bare await fetch( calls`)
  }
})

test('#69 startup update check has no multi-hour cooldown and stays silent on errors', () => {
  const ipcSrc = fs.readFileSync(path.resolve('src/main/ipc.ts'), 'utf8')
  assert.ok(!ipcSrc.includes('UPDATE_COOLDOWN_MS'), 'ipc.ts should not suppress startup checks for 6 hours (#69)')
  const checkHandler = ipcSrc.match(/app:check-updates[\s\S]*?\n  \}\)/)?.[0] ?? ''
  assert.ok(checkHandler.includes('autoCheckUpdates'), 'startup check should respect autoCheckUpdates setting')
  assert.ok(!checkHandler.includes('lastUpdateCheckAt <'), 'startup check should not compare lastUpdateCheckAt cooldown')

  const appSrc = fs.readFileSync(path.resolve('src/renderer/src/App.tsx'), 'utf8')
  assert.ok(appSrc.includes("res.status !== 'error'"), 'App.tsx startup check must ignore error responses silently (#69)')
  assert.ok(appSrc.includes('}, 3000)'), 'App.tsx startup check should be delayed so rendering is never blocked')
  const topBarSrc = fs.readFileSync(path.resolve('src/renderer/src/components/TopBar.tsx'), 'utf8')
  assert.ok(topBarSrc.includes('update-pill-btn'), 'TopBar should render the update pill button')
  assert.ok(
    topBarSrc.includes('availableUpdateVersion && onOpenUpdateNotice'),
    'update pill should render only when availableUpdateVersion is non-null'
  )
  assert.ok(
    appSrc.includes("setSettingsInitialTab('about')") && appSrc.includes('onOpenUpdateNotice'),
    'clicking the update pill should open SettingsModal on the about tab'
  )
})

test('#70 release notes render as Markdown in about tab', () => {
  const settingsSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
  assert.ok(settingsSrc.includes("import { MarkdownView } from './MarkdownView'"), 'SettingsModal should import MarkdownView (#70)')
  assert.ok(settingsSrc.includes('about-release-notes'), 'SettingsModal should use the about-release-notes container (#70)')
  assert.ok(settingsSrc.includes('<MarkdownView content={updateResult.releaseNotes}'), 'release notes must render via MarkdownView (#70)')
  assert.ok(!/<pre[\s\S]{0,400}updateResult\.releaseNotes/.test(settingsSrc), 'release notes must not render inside a raw <pre> (#70)')
  const css = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  assert.ok(css.includes('.about-release-notes h1'), 'global.css should style release-notes markdown typography (#70)')
})

test('#71 zoom anchor math pins the exact viewport pixel in PDF and flow readers', async () => {
  const { computePdfZoomAnchor, computePdfZoomScroll, computeFlowZoomAnchor, computeFlowZoomScroll } =
    await importTypeScript('../src/renderer/src/engine/zoomAnchor.ts')

  // --- PDF, viewport center, zoom in ---
  const stageRect = { left: 0, top: 0, width: 800, height: 600 }
  const oldPages = [
    { pageNumber: 2, rect: { left: 100, top: -1200, width: 600, height: 800 } },
    { pageNumber: 3, rect: { left: 100, top: -400, width: 600, height: 800 } },
    { pageNumber: 4, rect: { left: 100, top: 400, width: 600, height: 800 } }
  ]
  const centerAnchor = computePdfZoomAnchor(stageRect, oldPages, null)
  assert.equal(centerAnchor.pageNumber, 3)
  assert.equal(centerAnchor.viewportX, 400)
  assert.equal(centerAnchor.viewportY, 300)
  assert.ok(Math.abs(centerAnchor.relY - 0.875) < 1e-9)
  assert.ok(Math.abs(centerAnchor.relX - 0.5) < 1e-9)

  // after zoom-in the page is 1.3x larger; DOM rect observed post-reflow
  const newPageRect = { left: 70, top: -550, width: 780, height: 1040 }
  const currentScroll = { scrollTop: 1000, scrollLeft: 0, scrollHeight: 5200, scrollWidth: 1000 }
  const restored = computePdfZoomScroll(centerAnchor, stageRect, newPageRect, currentScroll)
  // verify: fraction (relX, relY) of the new page lands exactly on (viewportX, viewportY)
  const anchorContentY = newPageRect.top - stageRect.top + currentScroll.scrollTop + centerAnchor.relY * newPageRect.height
  const anchorContentX = newPageRect.left - stageRect.left + currentScroll.scrollLeft + centerAnchor.relX * newPageRect.width
  assert.ok(Math.abs(anchorContentY - restored.scrollTop - centerAnchor.viewportY) < 1e-9, 'zoom-in: vertical pixel drift must be zero')
  assert.ok(Math.abs(anchorContentX - restored.scrollLeft - centerAnchor.viewportX) < 1e-9, 'zoom-in: horizontal pixel drift must be zero')

  // --- PDF, cursor focal point, zoom out ---
  const focalAnchor = computePdfZoomAnchor(stageRect, oldPages, { clientX: 200, clientY: 100 })
  assert.equal(focalAnchor.pageNumber, 3)
  assert.equal(focalAnchor.viewportX, 200)
  assert.equal(focalAnchor.viewportY, 100)
  assert.ok(Math.abs(focalAnchor.relY - 0.625) < 1e-9)
  const zoomedOutPageRect = { left: 130, top: -310, width: 462, height: 616 }
  const outScroll = { scrollTop: 1000, scrollLeft: 0, scrollHeight: 3100, scrollWidth: 900 }
  const restoredOut = computePdfZoomScroll(focalAnchor, stageRect, zoomedOutPageRect, outScroll)
  const outContentY = zoomedOutPageRect.top - stageRect.top + outScroll.scrollTop + focalAnchor.relY * zoomedOutPageRect.height
  const outContentX = zoomedOutPageRect.left - stageRect.left + outScroll.scrollLeft + focalAnchor.relX * zoomedOutPageRect.width
  assert.ok(Math.abs(outContentY - restoredOut.scrollTop - focalAnchor.viewportY) < 1e-9, 'zoom-out focal: vertical pixel drift must be zero')
  assert.ok(Math.abs(outContentX - restoredOut.scrollLeft - focalAnchor.viewportX) < 1e-9, 'zoom-out focal: horizontal pixel drift must be zero')

  // --- focal outside the stage is clamped inside the viewport ---
  const clampedAnchor = computePdfZoomAnchor(stageRect, oldPages, { clientX: 5000, clientY: -40 })
  assert.equal(clampedAnchor.viewportX, 800)
  assert.equal(clampedAnchor.viewportY, 0)

  // --- Flow, eye-line (no focal) ---
  const flowStage = { left: 0, top: 0, width: 800, height: 600 }
  const flowBlocks = [
    { blockIndex: 10, sectionIndex: 2, top: -260, height: 140 },
    { blockIndex: 11, sectionIndex: 2, top: -120, height: 340 },
    { blockIndex: 12, sectionIndex: 3, top: 180, height: 200 }
  ]
  const flowAnchor = computeFlowZoomAnchor(flowStage, flowBlocks, null)
  assert.equal(flowAnchor.viewportY, 210) // 35% eye-line
  assert.equal(flowAnchor.blockIndex, 11)
  assert.equal(flowAnchor.sectionIndex, 2)
  // absoluteY = 210; block 11 spans -120..180; closest is block 11 (distance 30) vs block 12 (distance 0 at 180? no: 210-180=30 vs 210-(-120)=330)
  // verify fracY math is consistent with whichever block was chosen
  assert.ok(flowAnchor.fracY >= 0 && flowAnchor.fracY <= 1)

  const newBlockTop = -80
  const newBlockHeight = 360
  const flowTarget = computeFlowZoomScroll(flowAnchor, 0, newBlockTop, newBlockHeight, 500, 9000)
  const flowContentY = newBlockTop - 0 + 500 + flowAnchor.fracY * newBlockHeight
  assert.ok(Math.abs(flowContentY - flowTarget - flowAnchor.viewportY) < 1e-9, 'flow zoom: reading line drift must be zero')

  // --- Flow, focalY variant (virtualized section-anchored) ---
  const focalFlowAnchor = computeFlowZoomAnchor(flowStage, flowBlocks, 400)
  assert.equal(focalFlowAnchor.viewportY, 400)
  assert.equal(focalFlowAnchor.blockIndex, 12)
  assert.equal(focalFlowAnchor.sectionIndex, 3)
  const flowTarget2 = computeFlowZoomScroll(focalFlowAnchor, 0, 100, 240, 500, 9000)
  const flowContentY2 = 100 + 500 + focalFlowAnchor.fracY * 240
  assert.ok(Math.abs(flowContentY2 - flowTarget2 - focalFlowAnchor.viewportY) < 1e-9, 'flow focal zoom: reading line drift must be zero')

  // clamping: never negative, never past maxScrollTop
  const clamped = computeFlowZoomScroll(flowAnchor, 0, -100000, 200, 0, 300)
  assert.ok(clamped >= 0 && clamped <= 300)
})

test('Desktop renderer has zero native select elements and SelectMenu is unified', () => {
  const componentsDir = path.resolve('src/renderer/src/components')
  for (const file of fs.readdirSync(componentsDir)) {
    if (!file.endsWith('.tsx')) continue
    const src = fs.readFileSync(path.join(componentsDir, file), 'utf8')
    assert.ok(!src.includes('<select'), `${file} must not use native <select>`)
  }
  const selectMenuSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SelectMenu.tsx'), 'utf8')
  assert.ok(selectMenuSrc.includes("variant?: 'compact' | 'form'"), 'SelectMenu should support variant="form"')
  assert.ok(selectMenuSrc.includes('className?: string'), 'SelectMenu should accept className')
  assert.ok(selectMenuSrc.includes('is-up') && selectMenuSrc.includes('setOpenUp'), 'SelectMenu should flip upward when space below is tight')
  const css = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  assert.ok(css.includes('.select-menu-list.is-up'), 'global.css should style upward-flipping dropdowns')
  assert.ok(css.includes('.select-menu.is-form .select-menu-trigger'), 'global.css should style the form variant')
  assert.ok(css.includes('.select-menu.encoding-select-menu'), 'global.css should style the encoding picker')
  const settingsSrc = fs.readFileSync(path.resolve('src/renderer/src/components/SettingsModal.tsx'), 'utf8')
  assert.ok((settingsSrc.match(/<SelectMenu/g) ?? []).length >= 2, 'SettingsModal should use SelectMenu for search provider and close behavior')
  const topBarSrc = fs.readFileSync(path.resolve('src/renderer/src/components/TopBar.tsx'), 'utf8')
  assert.ok(topBarSrc.includes('encoding-select-menu'), 'TopBar encoding picker should use SelectMenu')
})

// --- EPUB (#68) helpers: minimal in-memory ZIP writer (store + deflate) ---
function crc32(buf) {
  let table = crc32.table
  if (!table) {
    table = crc32.table = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c
    }
  }
  let crc = -1
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff]
  return (crc ^ -1) >>> 0
}

function buildZip(entries) {
  // entries: Array<{ name: string, data: Buffer, deflate?: boolean }>
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const method = entry.deflate ? 8 : 0
    const compressed = entry.deflate ? zlib.deflateRawSync(entry.data) : entry.data
    const crc = crc32(entry.data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBuf, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += 30 + nameBuf.length + compressed.length
  }
  const cdStart = offset
  const cdBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(cdStart, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

function tinyPng() {
  // 1x1 transparent PNG
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
}

function makeSyntheticEpub({ withNav = true } = {}) {
  const png = tinyPng()
  const entries = [
    { name: 'mimetype', data: Buffer.from('application/epub+zip') },
    {
      name: 'META-INF/container.xml',
      data: Buffer.from(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`, 'utf8')
    },
    {
      name: 'OEBPS/content.opf',
      data: Buffer.from(`<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>合成测试电子书 &amp; 月光</dc:title>
    <dc:creator>Tester</dc:creator>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="fig1" href="images/fig1.png" media-type="image/png"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`, 'utf8'),
      deflate: true
    },
    {
      name: 'OEBPS/nav.xhtml',
      data: Buffer.from(`<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
<nav epub:type="toc">
  <ol>
    <li><a href="ch1.xhtml">第一章 开始</a>
      <ol>
        <li><a href="ch1.xhtml#sec-1">第一节 基础</a></li>
      </ol>
    </li>
    <li><a href="ch2.xhtml#sec-2">第二章 进阶</a></li>
  </ol>
</nav>
</body>
</html>`, 'utf8'),
      deflate: true
    },
    {
      name: 'OEBPS/toc.ncx',
      data: Buffer.from(`<?xml version="1.0"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/">
<navMap>
  <navPoint id="np1"><navLabel><text>第一章 开始</text></navLabel><content src="ch1.xhtml"/>
    <navPoint id="np2"><navLabel><text>第一节 基础</text></navLabel><content src="ch1.xhtml#sec-1"/></navPoint>
  </navPoint>
  <navPoint id="np3"><navLabel><text>第二章 进阶</text></navLabel><content src="ch2.xhtml#sec-2"/></navPoint>
</navMap>
</ncx>`, 'utf8'),
      deflate: true
    },
    { name: 'OEBPS/images/cover.png', data: png },
    { name: 'OEBPS/images/fig1.png', data: png },
    {
      name: 'OEBPS/ch1.xhtml',
      data: Buffer.from(`<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>ch1</title><script>alert('evil')</script></head>
<body>
<section>
  <h1 id="chapter-1">第一章 开始</h1>
  <p>这是第一章的第一段。</p>
  <h2 id="sec-1">第一节 基础</h2>
  <p>参见<a href="ch2.xhtml#sec-2">第二章第二节</a>的内容。</p>
  <div class="formula">E = mc^2</div>
  <p><img src="images/fig1.png" alt="图1"/></p>
  <svg viewBox="0 0 10 10"><rect x="0" y="0" width="10" height="10"/></svg>
  <script>alert('body-evil')</script>
</section>
</body>
</html>`, 'utf8'),
      deflate: true
    },
    {
      name: 'OEBPS/ch2.xhtml',
      data: Buffer.from(`<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
<section>
  <h1 id="chapter-2">第二章 进阶</h1>
  <h2 id="sec-2">第二节 深入</h2>
  <p>第二章内容，回到<a href="ch1.xhtml#sec-1">第一节</a>。</p>
  <svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="images/cover.png" width="10" height="10"/></svg>
</section>
</body>
</html>`, 'utf8'),
      deflate: true
    }
  ]
  if (!withNav) {
    // EPUB2-style: drop the nav document entirely
    const filtered = entries.filter((e) => e.name !== 'OEBPS/nav.xhtml')
    // strip properties="nav" from manifest so only NCX remains
    const opfIdx = filtered.findIndex((e) => e.name === 'OEBPS/content.opf')
    filtered[opfIdx] = {
      ...filtered[opfIdx],
      data: Buffer.from(filtered[opfIdx].data.toString('utf8').replace(' properties="nav"', '').replace(/<item id="nav"[^/]*\/>/g, ''), 'utf8')
    }
    return buildZip(filtered)
  }
  return buildZip(entries)
}

test('EPUB import archives book, extracts cover/images/OPF metadata, builds hierarchical Nav/NCX TOC, and parses into FlowReader chunks (#68)', async () => {
  const server = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron' : null },
      load(id) {
        return id === '\0test-electron'
          ? 'export const app = { getVersion: () => "1.0.6", getPath: () => "" }; export const BrowserWindow = class {}; export const dialog = {}; export const ipcMain = { handle() {} }; export const nativeImage = {}; export const shell = {}; export const safeStorage = { isEncryptionAvailable: () => false }'
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-epub-'))
  const filesDir = path.join(root, 'data', 'files')
  fs.mkdirSync(filesDir, { recursive: true })
  for (const d of ['captures', 'exports', 'plugins']) fs.mkdirSync(path.join(root, 'data', d), { recursive: true })

  let db
  try {
    const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
    const { importLocalFiles } = await server.ssrLoadModule('/src/main/ipc.ts')

    const epubPath = path.join(root, 'synthetic.epub')
    fs.writeFileSync(epubPath, makeSyntheticEpub())

    db = new LibraryDatabase(path.join(root, 'data', 'library.db'), path.join(root, 'data'))
    const pathsObj = {
      rootDir: path.join(root, 'data'),
      filesDir,
      capturesDir: path.join(root, 'data', 'captures'),
      exportsDir: path.join(root, 'data', 'exports'),
      pluginsDir: path.join(root, 'data', 'plugins'),
      dbPath: path.join(root, 'data', 'library.db'),
      settingsPath: path.join(root, 'data', 'settings.json')
    }
    const result = importLocalFiles([epubPath], db, pathsObj)
    assert.equal(result.skipped.length, 0, `import should not skip: ${JSON.stringify(result.skipped)}`)
    assert.equal(result.imported.length, 1)
    const doc = db.getDocument(result.imported[0].id) ?? result.imported[0]
    assert.equal(doc.format, 'epub')
    assert.equal(doc.title, '合成测试电子书 & 月光', 'title must come from <dc:title>, not filename')

    // Cover extracted and stored as PNG
    assert.ok(doc.coverId, 'coverId should be set')
    const coverPng = db.readDocumentCover(doc.id, doc.coverId)
    assert.ok(coverPng, 'cover bytes should be readable')
    assert.equal(coverPng[0], 0x89)
    assert.equal(coverPng[1], 0x50, 'cover must be PNG')

    // Archive files exist on disk
    assert.ok(fs.existsSync(path.join(filesDir, `${doc.id}.epub`)), 'original epub must be archived')
    const assetsDir = path.join(filesDir, `${doc.id}-assets`)
    const bookJsonPath = path.join(assetsDir, 'book.json')
    assert.ok(fs.existsSync(bookJsonPath), 'book.json must exist')
    const book = JSON.parse(fs.readFileSync(bookJsonPath, 'utf8'))
    assert.equal(book.title, '合成测试电子书 & 月光')

    // image extraction
    const assetFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.png'))
    assert.ok(assetFiles.length >= 2, `chapter images should be extracted, got: ${assetFiles}`)

    // HTML assembly assertions
    assert.ok(book.html.includes('moonbeam-asset://files/'), 'img src must be rewritten to moonbeam-asset URLs')
    assert.ok(!book.html.includes('<script'), 'script tags must be stripped')
    assert.ok(!book.html.includes('evil'), 'script content must be stripped')
    assert.ok(book.html.includes('<rect'), 'genuine inline svg diagrams must be preserved')
    assert.ok(book.html.includes('mb-epub-cover-wrap'), 'single-image svg wrapper must become a cover-wrap img')
    assert.ok(book.html.includes('id="epub-ch-0"'), 'chapter anchor epub-ch-0 must exist')
    assert.ok(book.html.includes('id="epub-ch-1"'), 'chapter anchor epub-ch-1 must exist')
    assert.ok(book.html.includes('is-chapter-break'), 'chapter 2 anchor must carry is-chapter-break')
    assert.ok(book.html.includes('href="#epub-ch-1--sec-2"'), 'cross-chapter link must map to sanitized epub anchor')
    assert.ok(book.html.includes('href="#epub-ch-0--sec-1"'), 'backward cross-chapter link must resolve too')
    assert.ok(book.html.includes('id="epub-ch-0--sec-1"'), 'element ids must be namespaced per chapter')

    // Hierarchical TOC from nav.xhtml
    assert.equal(book.toc.length, 3)
    assert.deepEqual(
      book.toc.map((t) => [t.id, t.title, t.level]),
      [
        ['epub-ch-0', '第一章 开始', 1],
        ['epub-ch-0--sec-1', '第一节 基础', 2],
        ['epub-ch-1--sec-2', '第二章 进阶', 1]
      ]
    )

    // EPUB2 NCX-only fallback
    const epub2Path = path.join(root, 'legacy.epub')
    fs.writeFileSync(epub2Path, makeSyntheticEpub({ withNav: false }))
    const result2 = importLocalFiles([epub2Path], db, pathsObj)
    assert.equal(result2.imported.length, 1)
    const doc2 = result2.imported[0]
    const book2 = JSON.parse(fs.readFileSync(path.join(filesDir, `${doc2.id}-assets`, 'book.json'), 'utf8'))
    assert.equal(book2.toc.length, 3, 'NCX fallback must produce the same hierarchical TOC')
    assert.equal(book2.toc[1].level, 2)
    assert.equal(book2.toc[1].id, 'epub-ch-0--sec-1')

    // deleteDocument cleans both archive and assets
    db.deleteDocument(doc.id)
    assert.ok(!fs.existsSync(path.join(filesDir, `${doc.id}.epub`)), 'delete must remove archived epub')
    assert.ok(!fs.existsSync(assetsDir), 'delete must remove epub assets dir')
  } finally {
    db?.close()
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('#71 flow zoom lock rescales measured heights and pins the anchor across renders', async () => {
  const { scaleMeasuredHeights } = await importTypeScript('../src/renderer/src/engine/zoomAnchor.ts')

  // zoom-in: font 16 -> 20, same width => scale = 1.25
  const measured = new Map([[0, 200], [1, 480], [2, 120]])
  scaleMeasuredHeights(measured, { fontSize: 16, contentWidth: 640 }, { fontSize: 20, contentWidth: 640 })
  assert.equal(measured.get(0), 250)
  assert.equal(measured.get(1), 600)
  assert.equal(measured.get(2), 150)
  assert.equal(measured.size, 3, 'all keys must be preserved')

  // zoom-out decreases heights smoothly
  scaleMeasuredHeights(measured, { fontSize: 20, contentWidth: 640 }, { fontSize: 16, contentWidth: 640 })
  assert.equal(measured.get(0), 200)
  assert.equal(measured.get(1), 480)

  // narrower width (more line wraps) increases height even at same font size
  const m2 = new Map([[0, 300]])
  scaleMeasuredHeights(m2, { fontSize: 16, contentWidth: 800 }, { fontSize: 16, contentWidth: 400 })
  assert.ok(m2.get(0) > 300, 'narrower content width should increase estimated heights')

  // clamping: extreme zoom never exceeds factor 2.0 / 0.5, never below 48px
  const m3 = new Map([[0, 100], [1, 2000]])
  scaleMeasuredHeights(m3, { fontSize: 10, contentWidth: 640 }, { fontSize: 40, contentWidth: 640 })
  assert.equal(m3.get(1), 4000, 'scale clamped at 2.0')
  scaleMeasuredHeights(m3, { fontSize: 40, contentWidth: 640 }, { fontSize: 10, contentWidth: 640 })
  assert.ok(m3.get(0) >= 48, 'heights never drop below 48px floor')

  const flowSrc = fs.readFileSync(path.resolve('src/renderer/src/components/FlowReader.tsx'), 'utf8')
  assert.ok(flowSrc.includes('zoomLockRef'), 'FlowReader must use the persistent zoomLockRef session')
  assert.ok(flowSrc.includes('scaleMeasuredHeights(measuredHeightsRef.current'), 'FlowReader must rescale measured heights instead of clearing them')
  assert.ok(flowSrc.includes('applyZoomAnchorLock'), 'FlowReader must implement applyZoomAnchorLock')
  assert.ok(flowSrc.includes('scheduleZoomLockRelease'), 'FlowReader must keep the lock alive across re-measure renders')
  // measuredHeightsRef.clear() is only legitimate on docId switch, never on zoom layout change
  const clearCalls = flowSrc.match(/measuredHeightsRef\.current\.clear\(\)/g) ?? []
  assert.ok(clearCalls.length <= 1, 'measuredHeightsRef must not be cleared on zoom layout change')
  assert.ok(!flowSrc.includes('pendingFlowAnchorRef'), 'old one-shot pendingFlowAnchorRef must be gone')
  assert.ok(
    flowSrc.includes("stage.addEventListener('wheel'") && flowSrc.includes("stage.addEventListener('pointerdown'"),
    'zoom lock must release on real user wheel/pointer interaction'
  )
  assert.ok(
    flowSrc.includes('pinnedSectionIndex: zoomLockRef.current?.anchor.sectionIndex ?? pinnedSectionIndex'),
    'zoom-locked section must stay pinned into the visible range'
  )

  const css = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  assert.ok(css.includes('.prose-paper .mb-epub-chapter-anchor'), 'EPUB chapter break CSS must target .prose-paper')
  assert.ok(!css.includes('.prose .mb-epub-chapter-anchor'), 'EPUB CSS must not target bare .prose')
  assert.ok(css.includes('.prose-paper .formula') && css.includes('.prose-paper svg'), 'EPUB formula/svg CSS must target .prose-paper')
})

test('Docsite hardening follow-up: 429 slow-start recovery and nested card deduplication', async () => {
  const sourceCode = fs.readFileSync(path.join(process.cwd(), 'src/main/sites/siteSource.ts'), 'utf8')
  assert.ok(sourceCode.includes('noteOriginSuccess') && sourceCode.includes('RECOVERY_STREAK'), '429 throttle should recover concurrency after consecutive successes')

  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-nested-card-'))
  const siteDir = path.join(root, 'sphinx')
  const archiveDir = path.join(root, 'archive')
  fs.mkdirSync(path.join(siteDir, '_static'), { recursive: true })
  fs.mkdirSync(path.join(archiveDir, 'files'), { recursive: true })
  fs.writeFileSync(path.join(siteDir, '_static', 'documentation_options.js'), 'var DOCUMENTATION_OPTIONS = {};')
  // Also exercises Sphinx < 5 unquoted JS object keys in searchindex.js
  fs.writeFileSync(path.join(siteDir, 'searchindex.js'), 'Search.setIndex({docnames:["index"],envversion:{sphinx:56},titles:["Nested Card Test"]})')
  fs.writeFileSync(path.join(siteDir, 'index.html'), `<!doctype html><html><head><title>Nested Card Test</title><script src="_static/documentation_options.js"></script></head><body><div role="main">
    <h1>Nested Card Test</h1>
    <div class="sd-card">
      <div class="sd-card-header">Header Text</div>
      <div class="sd-card-body"><p>Body Text</p><a class="sd-card-link" href="index.html">Inner Link</a></div>
    </div>
    <div class="cards"><a class="doc-card" href="index.html"><strong>Title</strong><span>Desc</span></a></div>
  </div></body></html>`)
  let db
  try {
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { importDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { localSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')
    db = new LibraryDatabase(path.join(archiveDir, 'library.db'), archiveDir)
    await importDocSite(await localSiteSource(siteDir), archiveDir, db)
    const site = db.listDocSites()[0]
    const page = db.listSitePages(site.id)[0]
    const html = fs.readFileSync(path.join(archiveDir, db.getDocument(page.id).filePath), 'utf8')
    assert.ok(html.includes('Header Text') && html.includes('Body Text'))
    assert.ok(html.includes('<strong>Title</strong> — <span>Desc</span>'))
    const cardMatches = html.match(/class="mb-card"/g) ?? []
    assert.equal(cardMatches.length, 1, 'Nested card link inside an outer card must not be wrapped as a second mb-card')
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Docsite plugins v2: detect rules, landing CTA, enum fallback chain, switcher scope, mergeSidebar, and callouts', async () => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-plugin-v2-'))
  const siteDir = path.join(root, 'site')
  const archiveDir = path.join(root, 'archive')
  fs.mkdirSync(path.join(siteDir, 'docs', 'guide'), { recursive: true })
  fs.mkdirSync(path.join(siteDir, 'v1'), { recursive: true })
  fs.mkdirSync(path.join(siteDir, 'search'), { recursive: true })
  fs.mkdirSync(path.join(archiveDir, 'files'), { recursive: true })

  // Marker file checked by detect.fileExists
  fs.writeFileSync(path.join(siteDir, 'search', 'index.js'), 'window.__DOCS_INDEX__ = {"data":{"pages":[{"loc":"docs/intro.html"},{"loc":"docs/guide/start.html"},{"loc":"v1/legacy.html"}]}};')

  // Landing page without doc body, linking to docs/intro.html
  fs.writeFileSync(path.join(siteDir, 'index.html'), `<!doctype html><html lang="en"><head><title>DemoDocs</title><meta name="generator" content="DemoPress"></head><body>
    <header class="hero"><a class="cta-docs" href="docs/intro.html">Get Started</a></header>
  </body></html>`)

  // Docs intro page with version switcher, sidebar showing intro + group, and a callout
  fs.writeFileSync(path.join(siteDir, 'docs', 'intro.html'), `<!doctype html><html lang="en"><head><title>Intro</title><meta name="generator" content="DemoPress"></head><body>
    <nav class="ver-switcher"><a href="../v1/legacy.html">v1</a></nav>
    <aside class="sidebar"><ul>
      <li class="nav-item"><a href="intro.html">Introduction</a></li>
      <li class="nav-item"><span>Guide</span><ul>
        <li class="nav-item"><a href="guide/start.html">Quick Start</a></li>
      </ul></li>
    </ul></aside>
    <main class="doc-body">
      <h1>Introduction</h1>
      <p>Welcome to DemoDocs.</p>
      <aside class="custom-tip"><p><strong>Tip</strong></p><p>Declarative callout preserved.</p></aside>
    </main>
  </body></html>`)

  // Guide page with expanded sidebar
  fs.writeFileSync(path.join(siteDir, 'docs', 'guide', 'start.html'), `<!doctype html><html lang="en"><head><title>Quick Start</title><meta name="generator" content="DemoPress"></head><body>
    <nav class="ver-switcher"><a href="../../v1/legacy.html">v1</a></nav>
    <aside class="sidebar"><ul>
      <li class="nav-item"><a href="../intro.html">Introduction</a></li>
      <li class="nav-item"><span>Guide</span><ul>
        <li class="nav-item"><a href="start.html">Quick Start</a></li>
      </ul></li>
    </ul></aside>
    <main class="doc-body">
      <h1>Quick Start</h1>
      <p>Install and run DemoDocs.</p>
    </main>
  </body></html>`)

  // Excluded older version page
  fs.writeFileSync(path.join(siteDir, 'v1', 'legacy.html'), `<!doctype html><html lang="en"><head><title>Legacy</title><meta name="generator" content="DemoPress"></head><body>
    <main class="doc-body"><h1>Legacy v1</h1><p>Old version.</p></main>
  </body></html>`)

  let db
  try {
    const { validateSiteProfile } = await vite.ssrLoadModule('/src/shared/plugins.ts')
    const { LibraryDatabase } = await vite.ssrLoadModule('/src/main/db.ts')
    const { importDocSite } = await vite.ssrLoadModule('/src/main/sites/docSite.ts')
    const { localSiteSource } = await vite.ssrLoadModule('/src/main/sites/siteSource.ts')

    const profile = {
      id: 'demopress-v2',
      name: 'DemoPress v2',
      marker: 'meta[name="generator"][content*="DemoPress"]',
      detect: {
        all: ['header.hero, main.doc-body'],
        fileExists: ['search/index.js']
      },
      landingLinkSelector: 'a.cta-docs',
      body: 'main.doc-body',
      sidebar: '.sidebar li.nav-item',
      mergeSidebar: true,
      callouts: '.custom-tip',
      scope: {
        langAttr: true,
        switcherSelector: '.ver-switcher a[href]'
      },
      enum: [
        { mode: 'sitemap', path: 'missing-sitemap.xml' },
        {
          mode: 'search-json',
          path: 'search/index.js',
          itemsKey: 'data.pages',
          locationKey: 'loc',
          stripPrefix: 'window.__DOCS_INDEX__ =',
          stripSuffix: ';'
        }
      ]
    }
    assert.equal(validateSiteProfile(profile).ok, true, 'v2 SiteProfile should pass validation')

    db = new LibraryDatabase(path.join(archiveDir, 'library.db'), archiveDir)
    const siteId = await importDocSite(await localSiteSource(siteDir), archiveDir, db, undefined, undefined, undefined, {
      profiles: [profile]
    })
    const pages = db.listSitePages(siteId)
    const pagePaths = pages.map((p) => p.path).sort()
    assert.deepEqual(pagePaths, ['docs/guide/start.html', 'docs/intro.html'], 'switcherSelector should exclude v1/ while enum fallback chain discovers docs pages')

    const navEntries = db.siteNavEntries(siteId)
    assert.ok(navEntries.some((n) => n.title === 'Guide' && n.path === null), 'mergeSidebar should preserve nested category nodes')
    assert.ok(navEntries.some((n) => n.title === 'Quick Start' && n.path === 'docs/guide/start.html'), 'mergeSidebar should include child pages')

    const introPage = pages.find((p) => p.path === 'docs/intro.html')
    const introHtml = fs.readFileSync(path.join(archiveDir, db.getDocument(introPage.id).filePath), 'utf8')
    assert.ok(introHtml.includes('class="mb-callout"'), 'callouts selector should be mapped to mb-callout')
    assert.ok(introHtml.includes('Declarative callout preserved.'), 'callout body text should be preserved')
  } finally {
    db?.close()
    await vite.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// fix/bug regression tests
// ---------------------------------------------------------------------------

function makeStoredZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const count = (text, pattern) => (text.match(pattern) ?? []).length

test('TXT paragraphs split on single newlines and whitespace-only lines, and chapter lines become headings', async () => {
  const server = await createSettingsTestServer()
  try {
    const { parsePlainTextToHtml } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')
    const lines = []
    for (let chapter = 1; chapter <= 3; chapter++) {
      lines.push(`第${chapter}章 试炼之路`)
      for (let p = 1; p <= 5; p++) lines.push(`　　这是第${chapter}章的第${p}段正文，讲述主角在山门之外苦修的经过，文字足够长以模拟真实小说段落。`)
    }
    for (const separator of ['\n', '\r\n', '\n　　\n', '\n \t\n', '\n\n']) {
      const html = parsePlainTextToHtml(lines.join(separator))
      assert.equal(count(html, /<h2>/g), 3, `chapters for separator ${JSON.stringify(separator)}`)
      assert.equal(count(html, /<p>/g), 15, `paragraphs for separator ${JSON.stringify(separator)}`)
      assert.ok(!html.includes('<br'), 'one-paragraph-per-line text is not glued together with <br>')
    }

    const dialogue = ['“你来了。”', '他点了点头，没有说话，只是把手里的那封信递了过去，目光落在窗外很远很远的地方。', '“嗯。”', '她接过信，沉默了很久。', '雨还在下。']
    assert.equal(count(parsePlainTextToHtml(dialogue.join('\n')), /<p>/g), 5, 'unindented lines of uneven length are separate paragraphs')

    const wrapped = [
      'The quick brown fox jumps over the lazy dog and keeps running through',
      'the forest until the sun goes down behind the hills, when it finally',
      'stops to rest.',
      '',
      'A second paragraph follows after a blank line and is also wrapped at',
      'roughly seventy columns like most plain-text books are.'
    ].join('\n')
    const wrappedHtml = parsePlainTextToHtml(wrapped)
    assert.equal(count(wrappedHtml, /<p>/g), 2, 'hard-wrapped blocks stay one paragraph each')
    assert.equal(count(wrappedHtml, /<br/g), 3)
    assert.match(parsePlainTextToHtml('1. 总则\n\n正文。'), /<h[23]>1\. 总则<\/h[23]>/, 'isolated numbered headings still work')
    assert.doesNotMatch(parsePlainTextToHtml('　　买了三样东西：\n　　1. 苹果\n　　2. 香蕉'), /<h[23]>/, 'numbered lines inside a block are not headings')
    assert.equal(parsePlainTextToHtml('论语\n孔子'), '<p>论语<br />孔子</p>', 'short title/author blocks stay one paragraph')
    assert.equal(
      count(parsePlainTextToHtml('购物清单：\n- 牛奶\n- 面包很新鲜\n- 鸡蛋\n- 黄油'), /<p>/g),
      1,
      'short unindented bullet lists stay grouped'
    )
    const bbs = parsePlainTextToHtml('　　第一段第一行被折行了\n第一段第二行没有缩进。\n　　第二段另起一段。')
    assert.equal(bbs, '<p>第一段第一行被折行了<br />第一段第二行没有缩进。</p>\n<p>第二段另起一段。</p>')
    assert.doesNotMatch(parsePlainTextToHtml('第三章我们已经讨论过这个问题。'), /<h[23]>/, 'sentences starting with 第X章 are not headings')
    assert.doesNotMatch(parsePlainTextToHtml('Chapter 3 introduces the architecture.'), /<h[23]>/, 'English sentences starting with Chapter N are not headings')
  } finally {
    await server.close()
  }
})

test('EPUB XHTML self-closing tags are expanded so the HTML parser cannot swallow following content', async () => {
  const server = await createSettingsTestServer()
  try {
    const { normalizeXhtmlSelfClosingTags } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')
    assert.equal(
      normalizeXhtmlSelfClosingTags('<p><a id="p1"/>正文</p><div class="pb"/><br/><img src="a.png"/><hr />'),
      '<p><a id="p1"></a>正文</p><div class="pb"></div><br/><img src="a.png"/><hr />'
    )
    assert.equal(normalizeXhtmlSelfClosingTags('甲<i/>乙<span title="a/b" class=\'x\' />丙'), '甲<i></i>乙<span title="a/b" class=\'x\'></span>丙')
    assert.equal(normalizeXhtmlSelfClosingTags('<pre>&lt;div/&gt; 5 / 2 > 1</pre>'), '<pre>&lt;div/&gt; 5 / 2 > 1</pre>')
  } finally {
    await server.close()
  }
})

test('EPUB id namespacing only touches real tags and versioned archives are re-extracted', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-epub-ids-'))
  try {
    const { extractAndArchiveEpub, isEpubArchiveCurrent } = await server.ssrLoadModule('/src/main/epubArchive.ts')
    const epub = makeStoredZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      'OEBPS/content.opf': '<package><metadata><dc:title>Vue</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>',
      'OEBPS/c1.xhtml': '<html><body><h1 id="ch1" title="a > b">挂载</h1><pre><code>&lt;div id="app"&gt;&lt;/div&gt;</code></pre><p>文本 id=\'x\' 也算。</p></body></html>'
    })
    const parsed = extractAndArchiveEpub({ epubBuffer: epub, docId: 'book', filesDir: root })
    assert.ok(parsed.html.includes('&lt;div id="app"&gt;'), 'code sample text keeps its id attribute')
    assert.ok(parsed.html.includes("文本 id='x' 也算。"), 'prose text is untouched')
    assert.ok(parsed.html.includes('<h1 id="epub-ch-0--ch1" title="a > b">'), 'element ids are still namespaced')

    const bookJson = path.join(root, 'book-assets', 'book.json')
    assert.equal(isEpubArchiveCurrent(bookJson), true)
    assert.equal(JSON.parse(fs.readFileSync(bookJson, 'utf8')).html, parsed.html)
    fs.writeFileSync(bookJson, JSON.stringify({ title: 'Vue', html: '<p>old</p>', toc: [] }))
    assert.equal(isEpubArchiveCurrent(bookJson), false, 'archives written by older versions are re-extracted')
    assert.equal(isEpubArchiveCurrent(path.join(root, 'missing.json')), false)
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Markdown math protection leaves dollar signs inside nested and indented code blocks alone', async () => {
  const server = await createSettingsTestServer()
  try {
    const { renderMarkdownWithMath } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')
    const samples = {
      'fence inside a list item': '1. 配置环境变量：\n\n   ```bash\n   export PATH="$HOME/bin:$PATH"\n   ```\n',
      'fence inside a blockquote': '> ```sh\n> echo "$USER@$HOST"\n> ```\n',
      'indented code block': '示例：\n\n    echo "$USER@$HOST"\n',
      'top-level fence': '```bash\nexport PATH="$HOME/bin:$PATH"\n```\n',
      'unclosed fence': '```bash\necho "$A:$B"\n'
    }
    for (const [label, markdown] of Object.entries(samples)) {
      const html = renderMarkdownWithMath(markdown)
      assert.ok(!html.includes('katex'), `${label} must not be rendered as math`)
      assert.ok(html.includes('$'), `${label} keeps its dollar signs`)
    }
    const mixed = renderMarkdownWithMath('行内 $a_b$ 公式。\n\n- 步骤：\n\n  ```sh\n  echo "$X:$Y"\n  ```\n')
    assert.equal(count(mixed, /class="katex"/g), 1, 'math outside code is still rendered')
    assert.ok(mixed.includes('echo &quot;$X:$Y&quot;'))

    const displayWithBlankIndent = renderMarkdownWithMath('$$\n\n    x_1 + y_1 = z_1\n$$\n')
    assert.ok(displayWithBlankIndent.includes('bandu-math-block') && !displayWithBlankIndent.includes('BANDU_CODE'),
      'indented lines after a blank line inside $$...$$ stay math instead of becoming an indented code block')
    const rawCodeTag = renderMarkdownWithMath('内联 HTML <code>$HOME/$USER</code> 与公式 $k_1$。')
    assert.equal(count(rawCodeTag, /class="katex"/g), 1, 'raw HTML <code> keeps literal dollar signs')
    assert.ok(rawCodeTag.includes('<code>$HOME/$USER</code>'))
  } finally {
    await server.close()
  }
})

test('Exported note screenshots stay linked when the export file name contains spaces or brackets', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-export-link-'))
  try {
    const { writeNotesExportFile } = await server.ssrLoadModule('/src/main/exporter.ts')
    fs.mkdirSync(path.join(root, 'captures'), { recursive: true })
    fs.writeFileSync(path.join(root, 'captures', 'abc.png'), Buffer.from([137, 80, 78, 71]))
    const doc = { id: 'd', title: 'Attention (v2) 论文', format: 'pdf', outlineMd: null }
    const note = {
      id: 'n', docId: 'd', anchor: null, quoteText: null, imagePath: 'captures/abc.png',
      highlightColor: 'amber', markStyle: 'highlight', contentMd: '公式', createdAt: 1, updatedAt: 1
    }
    const target = path.join(root, 'out', 'Attention (v2) 论文-MoonBeam-notes.md')
    writeNotesExportFile(target, root, doc, [note])
    const line = fs.readFileSync(target, 'utf8').split('\n').find((item) => item.includes('截图'))
    const src = /<img src="([^"]+)"/.exec(marked.parse(line))?.[1]
    assert.ok(src, `image link must be valid Markdown: ${line}`)
    assert.equal(decodeURIComponent(src), './Attention (v2) 论文-MoonBeam-notes_assets/abc.png')
    assert.ok(line.includes('论文'), 'non-ASCII path segments stay readable')
    assert.ok(fs.existsSync(path.join(root, 'out', 'Attention (v2) 论文-MoonBeam-notes_assets', 'abc.png')))
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('DuckDuckGo result links are decoded exactly once', async () => {
  const server = await createSettingsTestServer()
  const originalFetch = globalThis.fetch
  try {
    const { performWebSearch } = await server.ssrLoadModule('/src/main/search.ts')
    const targets = ['https://example.com/search?q=C%2B%2B%20%26%20Rust&lang=zh', 'https://example.com/report/100%25-coverage', 'https://example.com/a%2Fb/c']
    globalThis.fetch = async () => new Response(targets.map((target) =>
      `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}&amp;rut=1">T</a><a class="result__snippet" href="x">s</a>`).join('\n'))
    const results = await performWebSearch('q', { provider: 'duckduckgo' })
    assert.deepEqual(results.map((item) => item.url), targets)
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
  }
})

test('Legacy text encodings other than GBK are recognised without disturbing GBK detection', async () => {
  const { decodeTextBytes } = await importTypeScript('../src/shared/textEncoding.ts')
  const cases = [
    ['big5', 'b36fac4fa440add3c163c5e9a4a4a4e5b4fab8d5a4e5a5f3a141a5cea8d3c5e7c3d2bd73bd58a6dbb0cac3d1a74fac4fa75fafe0b0f7a5bfbd54a4c0bfeba46aa4adbd58bb50b0eabcd0bd58aabaae74b2a7a143a7daadcca662b36fb8cca668bc67b458a579b8dca141c5fdb160a5cea672aababcc6b671a8acb0f7a668a143', '這是一個繁體中文測試文件'],
    ['gb18030', 'd5e2cac7d2bbb8f6bcf2cce5d6d0cec4b2e2cad4cec4bcfea3acd3c3c0b4d1e9d6a4b1e0c2ebd7d4b6afcab6b1f0b2bbbbe1b0d1b9fab1eac2ebcef3c5d0b3c9c6e4cbfbb1e0c2eba1a3ced2c3c7d4dad5e2c0efb6e0d0b4bcb8bee4bbb0a3acc8c3b3a3d3c3d7d6b5c4cafdc1bfd7e3b9bbb6e0a1a3', '这是一个简体中文测试文件'],
    ['shift_jis', '82b182ea82cd93fa967b8cea82cc8365834c8358836782c582b7814295b68e9a8352815b836882cc8ea993ae94bb95ca82aa90b382b582ad93ae82ad82a982c782a482a982f083658358836782b582dc82b7814282e082a48fad82b595b68fcd82f08f9182a282c482a882ab82dc82b78142', 'これは日本語のテキストです'],
    ['euc-kr', 'c0ccb0cdc0ba20c7d1b1b9beee20c5d8bdbac6aec0d4b4cfb4d92e20b9aec0da20c0cec4dab5f920c0dab5bf20b0a8c1f6b0a120bfc3b9d9b8a3b0d420b5bfc0dbc7cfb4c2c1f620c5d7bdbac6aec7d5b4cfb4d92e20b9aec0e5c0bb20c1b6b1dd20b4f520c0fbbeee20b5d3b4cfb4d92e', '이것은 한국어 텍스트입니다'],
    ['gb18030', 'd0feccfad6d8bda3c6d7', '玄铁重剑谱']
  ]
  for (const [encoding, hex, prefix] of cases) {
    const decoded = decodeTextBytes(new Uint8Array(Buffer.from(hex, 'hex')))
    assert.equal(decoded.encoding, encoding, `${prefix} should be detected as ${encoding}`)
    assert.ok(decoded.text.startsWith(prefix), `${encoding} text decodes correctly: ${decoded.text.slice(0, 12)}`)
  }
})

test('Case-insensitive find keeps offsets aligned when lower-casing changes string length', async () => {
  const { findAllTextMatches } = await importTypeScript('../src/renderer/src/engine/findInDocument.ts')
  const text = 'İstanbul İzmir: Reading NOTES and notes'
  const hits = findAllTextMatches(text, 'notes')
  assert.deepEqual(hits.map((hit) => text.slice(hit.start, hit.end)), ['NOTES', 'notes'])
  assert.deepEqual(findAllTextMatches(text, 'NOTES', true).map((hit) => text.slice(hit.start, hit.end)), ['NOTES'])
  assert.deepEqual(findAllTextMatches('aXbxc', 'x').map((hit) => hit.start), [1, 3])
})

test('PDF page text joins CJK runs across line breaks so wrapped phrases stay searchable', async () => {
  const { joinPdfTextItems, searchPdfPageTexts } = await importTypeScript('../src/renderer/src/engine/findInDocument.ts')
  const page = joinPdfTextItems(['机器', '学习是人工智能', 'machine', 'learning', '的分支，', '', '  应用广泛。 '])
  assert.equal(page, '机器学习是人工智能 machine learning 的分支，应用广泛。')
  assert.equal(searchPdfPageTexts([page], '机器学习').length, 1)
  assert.equal(joinPdfTextItems(['Hello', 'world']), 'Hello world')
})

test('Long-document outline segments are sampled evenly and report truncation', async () => {
  const server = await createSettingsTestServer()
  const { sampleOutlineSegment } = await server.ssrLoadModule('/src/renderer/src/engine/prompts.ts')
  await server.close()
  const small = [{ headingPath: '一', content: '短文。' }, { headingPath: null, content: '结尾。' }]
  assert.deepEqual(sampleOutlineSegment(small, 9000), { text: '[一]\n短文。\n\n结尾。', truncated: false })
  const chunks = Array.from({ length: 120 }, (_, i) => ({ headingPath: null, content: `【块${i}】` + '字'.repeat(495) }))
  const sampled = sampleOutlineSegment(chunks, 9000)
  assert.equal(sampled.truncated, true)
  assert.ok(sampled.text.length <= 9000)
  assert.ok(sampled.text.includes('【块0】'), 'keeps the beginning')
  assert.ok(/【块(5\d|6\d)】/.test(sampled.text), 'covers the middle')
  assert.ok(/【块1(0\d|1\d)】/.test(sampled.text), 'covers the end')
})

test('Reasoning models are called without temperature and with max_completion_tokens', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-reasoning-'))
  const originalFetch = globalThis.fetch
  try {
    const { SettingsStore } = await server.ssrLoadModule('/src/main/settings.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const store = new SettingsStore(path.join(root, 'settings.json'))
    const gateway = new LlmGateway(store, root)
    const bodies = []
    const sse = () => new Response('data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200 })
    globalThis.fetch = async (_url, options) => {
      bodies.push(JSON.parse(options.body))
      return sse()
    }
    const run = async (requestId) => {
      const events = []
      await gateway.streamChat({ requestId, messages: [{ role: 'user', content: 'hi' }] }, (event) => events.push(event))
      return events
    }

    store.saveSettings({ apiKey: 'k', model: 'gpt-4o' })
    await run('a')
    assert.equal(bodies.at(-1).temperature, 0.35)

    for (const model of ['o3-mini', 'openai/o4-mini', 'gpt-5', 'GPT-5-mini']) {
      store.saveSettings({ model, maxTokens: null })
      await run(`plain-${model}`)
      assert.ok(!('temperature' in bodies.at(-1)), `${model} must not receive temperature`)
      assert.ok(!('max_tokens' in bodies.at(-1)) && !('max_completion_tokens' in bodies.at(-1)))
      store.saveSettings({ maxTokens: 512 })
      await run(`capped-${model}`)
      assert.equal(bodies.at(-1).max_completion_tokens, 512)
      assert.ok(!('max_tokens' in bodies.at(-1)))
    }
    assert.equal((await gateway.testConnection({ model: 'o3-mini' })).ok, true)
    assert.ok(!('max_tokens' in bodies.at(-1)) && !('temperature' in bodies.at(-1)))

    store.saveSettings({ model: 'some-new-reasoner', maxTokens: 256 })
    bodies.length = 0
    let calls = 0
    globalThis.fetch = async (_url, options) => {
      bodies.push(JSON.parse(options.body))
      calls += 1
      return calls === 1
        ? new Response('{"error":{"message":"Unsupported parameter: \'max_tokens\' is not supported with this model. Use \'max_completion_tokens\' instead."}}', { status: 400 })
        : sse()
    }
    const events = await run('fallback')
    assert.equal(events.at(-1).type, 'done', 'an unsupported-parameter 400 is retried once')
    assert.equal(bodies.length, 2)
    assert.equal(bodies[0].max_tokens, 256)
    assert.equal(bodies[1].max_completion_tokens, 256)
    assert.ok(!('temperature' in bodies[1]) && !('max_tokens' in bodies[1]))
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Tutor history only attaches the selection to the user turn that asked about it', async () => {
  const server = await createSettingsTestServer()
  try {
    const { buildTutorContext } = await server.ssrLoadModule('/src/main/tutorContext.ts')
    const message = (id, role, content) => ({
      id, sessionId: 's', docId: 'd', role, content, quoteText: '熵是无序程度的度量', imagePath: null,
      sources: [], evidence: [], usage: null, createdAt: 1
    })
    const { messages } = buildTutorContext({
      title: 'T', instruction: 'i', chunks: [], includeFullText: false, inputBudget: 40000,
      history: [message('u', 'user', '什么意思？'), message('a', 'assistant', '这是回答。')],
      checkpoint: { summary: '', throughId: null }, question: '继续', retrieve: () => []
    })
    assert.equal(messages.find((item) => item.role === 'assistant').content, '这是回答。')
    assert.equal(messages.find((item) => item.role === 'user').content, '选区：熵是无序程度的度量\n什么意思？')
  } finally {
    await server.close()
  }
})

test('Stopping a tutor answer keeps the text generated so far', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-stop-'))
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { TutorChat } = await server.ssrLoadModule('/src/main/tutorChat.ts')
    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    db.insertDocument({ id: 'doc', title: 'T', format: 'md', filePath: 'files/doc.md', fileHash: 'h' })
    db.replaceChunks('doc', [{ chunkIndex: 0, pageNumber: null, headingPath: null, content: '熵是系统无序程度的度量。' }])
    const settings = {
      getRuntimeConfig: () => ({ baseUrl: 'http://x/v1', model: 'gpt-4o', maxTokens: null }),
      getPublicSettings: () => ({ customPrompts: { ask: '' } })
    }
    const pending = new Map()
    const deltas = { r1: ['熵越大，', '系统越无序'], r2: ['不该保留'], r3: [] }
    const llm = {
      abort(requestId) { pending.get(requestId)?.() },
      streamChat(req, emit, onPrepared) {
        onPrepared(req.messages)
        for (const delta of deltas[req.requestId]) emit({ requestId: req.requestId, type: 'delta', delta })
        return new Promise((resolve) => pending.set(req.requestId, resolve))
      }
    }
    const tutor = new TutorChat(db, llm, settings)
    const ask = (requestId) => {
      const session = db.createChatSession('doc')
      void tutor.start({ requestId, sessionId: session.id, question: '熵是什么？', includeFullText: true, enableWebSearch: false }, () => {})
      return session.id
    }
    const roles = (sessionId) => db.listChatMessages(sessionId).map((item) => item.role)

    const kept = ask('r1')
    const saved = tutor.abort('r1')
    assert.equal(saved?.role, 'assistant')
    assert.equal(saved.content, '熵越大，系统越无序')
    assert.deepEqual(roles(kept), ['user', 'assistant'])
    assert.equal(db.getTutorReplay(kept)?.messages.at(-1).content, '熵越大，系统越无序', 'the stopped turn joins the next request')
    assert.equal(tutor.abort('r1'), null, 'stopping twice saves nothing more')

    const deleted = ask('r2')
    tutor.abortSession(deleted, false)
    assert.deepEqual(roles(deleted), ['user'], 'a session being deleted does not get a partial answer')

    const silent = ask('r3')
    assert.equal(tutor.abort('r3'), null, 'nothing is saved before the first token')
    assert.deepEqual(roles(silent), ['user'])
    db.close()
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Tutor drawer shows selections on user bubbles only, keeps stopped answers and follows output only at the bottom', () => {
  const drawer = fs.readFileSync(path.resolve('src/renderer/src/components/RightDrawer.tsx'), 'utf8')
  assert.ok(drawer.includes("msg.role === 'user' && msg.quoteText") && drawer.includes("msg.role === 'user' && msg.imagePath"))
  assert.ok(/abortLlmStream\(requestId\)\s*\.then\(/.test(drawer), 'stop shows the answer the main process saved')
  assert.ok(drawer.includes('stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <'))
  assert.ok(!drawer.includes("scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' })"))
})

test('Reader UI guards document deletion, finishes selections outside the text, waits for PDF find highlights, labels sampled outlines and damps pinch zoom', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const left = read('src/renderer/src/components/LeftDrawer.tsx')
  assert.ok(left.includes('confirmDeleteId !== doc.id') && left.includes('确认删除'), 'reader document list asks before deleting')
  const flow = read('src/renderer/src/components/FlowReader.tsx')
  assert.ok(flow.includes("window.addEventListener('mouseup', finishSelection)") && !flow.includes('onMouseUp={handleMouseUp}'))
  const pdf = read('src/renderer/src/components/PdfReader.tsx')
  assert.ok(pdf.includes("window.addEventListener('mouseup', finishSelection)") && !pdf.includes('onMouseUp={() => void finishMarqueeOrSelection()}'))
  assert.ok(pdf.includes('timer = window.setTimeout(centerOnMatch, 80)') && !pdf.includes('}, 120)'), 'find waits for the highlight to exist')
  assert.equal((pdf.match(/joinPdfTextItems\(/g) ?? []).length, 3, 'page text for selection, indexing and find shares one joiner')
  assert.ok(!pdf.includes(".join(' ')"))
  const outline = read('src/renderer/src/components/ReaderOutline.tsx')
  assert.ok(outline.includes('sampleOutlineSegment(slice)') && outline.includes('OUTLINE_SAMPLED_NOTICE'))
  const app = read('src/renderer/src/App.tsx')
  assert.ok(app.includes('wheelZoomRef') && app.includes('Math.abs(wheel.acc) < 40'))
})

test('Mobile reader keeps stopped answers, follows chat output only at the bottom and shares PDF text joining', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const reader = read('src/mobile/components/MobileReader.tsx')
  assert.ok(/abortLlmStream\(requestId\)\s*\.then\(/.test(reader), 'stop shows the answer the native side saved')
  assert.ok(reader.includes('chatStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <'))
  assert.ok(!reader.includes("scrollIntoView({ behavior: 'smooth', block: 'end' })"))
  assert.ok(reader.includes('sampleOutlineSegment(slice)') && reader.includes('OUTLINE_SAMPLED_NOTICE'))
  const flow = read('src/mobile/components/MobileFlowReader.tsx')
  assert.ok(flow.includes('resolveFlowNotesForSections(sections, notes)') && flow.includes('resolveFlowAnchorForSections(sections, jumpTarget.anchor)'))
  const pdf = read('src/mobile/components/MobilePdfReader.tsx')
  assert.equal((pdf.match(/joinPdfTextItems\(/g) ?? []).length, 2, 'indexing and find share the desktop text joiner')
  assert.ok(!pdf.includes(".join(' ')"))
})

test('Flow notes saved against older block layouts re-anchor to the new blocks in memory', async () => {
  const { reanchorFlowNotes } = await importTypeScript('../src/renderer/src/engine/noteReanchor.ts')
  const blocks = [
    { blockIndex: 0, text: '第一章 试炼之路' },
    { blockIndex: 1, text: '第一段：山门之外风雪交加。' },
    { blockIndex: 2, text: '第二段：玄铁重剑，重剑无锋，大巧不工。' },
    { blockIndex: 3, text: '第三段：重剑无锋四个字刻在剑柄上。' }
  ]
  const mkNote = (id, anchor) => ({
    id, docId: 'd', anchor, quoteText: anchor.quote, imagePath: null,
    highlightColor: 'amber', markStyle: 'highlight', contentMd: 'n', createdAt: 1, updatedAt: 1
  })
  const unchanged = mkNote('ok', { kind: 'flow', blockIndex: 1, startOffset: 4, endOffset: 12, quote: '山门之外风雪交加' })
  const shiftedSingle = mkNote('s1', {
    kind: 'flow', blockIndex: 0, startOffset: 24, endOffset: 28,
    quote: '重剑无锋', prefix: '玄铁重剑，', suffix: '，大巧不工'
  })
  const shiftedSecond = mkNote('s2', {
    kind: 'flow', blockIndex: 0, startOffset: 40, endOffset: 44,
    quote: '重剑无锋', prefix: '第三段：', suffix: '四个字刻'
  })
  const splitAcrossBlocks = mkNote('span', {
    kind: 'flow', blockIndex: 0, startOffset: 10, endOffset: 24,
    quote: '风雪交加。\n第二段：玄铁重剑', prefix: '山门之外', suffix: '，重剑无锋'
  })
  const resolved = reanchorFlowNotes(blocks, [unchanged, shiftedSingle, shiftedSecond, splitAcrossBlocks])
  assert.strictEqual(resolved[0], unchanged, 'matching note reference is preserved')
  assert.equal(resolved[1].anchor.blockIndex, 2)
  assert.equal(blocks[2].text.slice(resolved[1].anchor.startOffset, resolved[1].anchor.endOffset), '重剑无锋')
  assert.equal(resolved[2].anchor.blockIndex, 3)
  assert.equal(blocks[3].text.slice(resolved[2].anchor.startOffset, resolved[2].anchor.endOffset), '重剑无锋')
  assert.equal(resolved[3].anchor.blockIndex, 1)
  assert.equal(resolved[3].anchor.endBlockIndex, 2)
  assert.equal(blocks[1].text.slice(resolved[3].anchor.startOffset), '风雪交加。')
  assert.equal(blocks[2].text.slice(0, resolved[3].anchor.endBlockOffset), '第二段：玄铁重剑')
})

test('Custom AI search omits temperature when configured with a reasoning model', async () => {
  const server = await createSettingsTestServer()
  const originalFetch = globalThis.fetch
  try {
    const { performWebSearch } = await server.ssrLoadModule('/src/main/search.ts')
    const bodies = []
    globalThis.fetch = async (_url, options) => {
      bodies.push(JSON.parse(options.body))
      return new Response(JSON.stringify({ choices: [{ message: { content: '[Ref](https://example.com/a)' } }] }), { status: 200 })
    }
    await performWebSearch('q', { provider: 'custom-ai', aiSearchBaseUrl: 'https://api.openai.com/v1', aiSearchModel: 'o4-mini', aiSearchApiKey: 'k' })
    assert.ok(!('temperature' in bodies.at(-1)))
    await performWebSearch('q', { provider: 'custom-ai', aiSearchBaseUrl: 'https://api.openai.com/v1', aiSearchModel: 'gpt-4o-mini', aiSearchApiKey: 'k' })
    assert.equal(bodies.at(-1).temperature, 0.2)
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
  }
})

test('SSE streaming flushes an unterminated final line and keeps non-empty answers when [DONE] is omitted', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-sse-eof-'))
  const originalFetch = globalThis.fetch
  try {
    const { SettingsStore } = await server.ssrLoadModule('/src/main/settings.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const store = new SettingsStore(path.join(root, 'settings.json'))
    store.saveSettings({ apiKey: 'k', model: 'gpt-4o' })
    const gateway = new LlmGateway(store, root)
    const collect = async (sseText) => {
      globalThis.fetch = async () => new Response(sseText, { status: 200 })
      const events = []
      await gateway.streamChat(
        { requestId: `sse-${Math.random()}`, usageRequested: true, messages: [{ role: 'user', content: 'hi' }] },
        (ev) => events.push(ev)
      )
      return events
    }

    const noDone = await collect('data: {"choices":[{"delta":{"content":"完整回答"},"finish_reason":null}]}')
    assert.equal(noDone.at(-1).type, 'done', 'EOF without [DONE] or trailing newline still completes when text arrived')
    assert.equal(noDone.at(-1).fullText, '完整回答')

    const trailingUsage = await collect(
      'data: {"choices":[{"delta":{"content":"答案"},"finish_reason":"stop"}]}\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5}}'
    )
    assert.equal(trailingUsage.at(-1).type, 'done')
    assert.equal(trailingUsage.at(-1).usage?.inputTokens, 12)

    const emptyDrop = await collect('data: {"choices":[{"delta":{},"finish_reason":null}]}\n\n')
    assert.equal(emptyDrop.at(-1).type, 'error', 'empty stream without finish_reason still reports interruption')
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Chinese long-sentence RAG search recalls tail technical terms instead of truncating at 13 chars', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-cjk-rag-'))
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    db.insertDocument({ id: 'd', title: 'DL', format: 'md', filePath: 'files/d.md', fileHash: 'h' })
    db.replaceChunks('d', [
      { chunkIndex: 0, pageNumber: 1, headingPath: '引言', content: '这篇文章主要总结了深度学习的发展历程与基本背景。' },
      { chunkIndex: 1, pageNumber: 2, headingPath: '背景', content: '早期神经网络训练困难，计算资源有限。' },
      { chunkIndex: 2, pageNumber: 8, headingPath: '方法', content: '链式法则用于推导反向传播算法的核心公式与梯度更新。' }
    ])
    const hits = db.searchChunks('d', '请帮我详细总结一下这篇文章中关于反向传播算法的核心公式', 2)
    assert.equal(hits[0]?.chunkIndex, 2, 'tail domain terms outrank filler words in the opening')
    db.close()
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Tutor replay key refreshes once incremental PDF indexing completes or outline changes', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-pdf-replay-'))
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { TutorChat } = await server.ssrLoadModule('/src/main/tutorChat.ts')
    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    db.insertDocument({ id: 'p', title: 'PDF', format: 'pdf', filePath: 'files/p.pdf', fileHash: 'hp' })
    db.appendPdfIndexBatch('p', 1, ['第一页内容', '第二页内容'], 4)
    const session = db.createChatSession('p')
    const settings = {
      getRuntimeConfig: () => ({ baseUrl: 'http://x/v1', model: 'gpt-4o', maxTokens: null }),
      getPublicSettings: () => ({ customPrompts: { ask: '' } })
    }
    const fakeLlm = {
      abort() {},
      async streamChat(req, emit, onPrepared) {
        onPrepared(req.messages)
        emit({ requestId: req.requestId, type: 'done', fullText: '答复', sources: [] })
      }
    }
    const tutor = new TutorChat(db, fakeLlm, settings)
    await tutor.start({ requestId: 'q1', sessionId: session.id, question: '第一页讲了什么？', includeFullText: true, enableWebSearch: false }, () => {})
    assert.equal(db.getTutorReplay(session.id)?.mode, 'retrieval', 'partial PDF index uses retrieval mode')

    db.appendPdfIndexBatch('p', 3, ['第三页内容', '第四页内容'], 4)
    await tutor.start({ requestId: 'q2', sessionId: session.id, question: '第四页讲了什么？', includeFullText: true, enableWebSearch: false }, () => {})
    assert.equal(db.getTutorReplay(session.id)?.mode, 'full', 'once PDF indexing finishes, session upgrades to full mode')
    db.close()
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('PluginRuntimeManager rolls back styles and hooks on onload failure and guards concurrent reloads', async () => {
  const server = await createSettingsTestServer()
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  try {
    const { PluginRuntimeManager } = await server.ssrLoadModule('/src/renderer/src/engine/pluginRuntime.ts')
    const appendedStyles = []
    globalThis.document = {
      createElement: () => {
        const el = {
          attrs: {},
          textContent: '',
          parentNode: null,
          setAttribute(k, v) { this.attrs[k] = v },
          remove() { if (this.parentNode) this.parentNode.removeChild(this) }
        }
        return el
      },
      head: {
        appendChild(el) { el.parentNode = this; appendedStyles.push(el) },
        removeChild(el) {
          el.parentNode = null
          const idx = appendedStyles.indexOf(el)
          if (idx >= 0) appendedStyles.splice(idx, 1)
        }
      }
    }
    let resolveSlow
    globalThis.window = {
      api: {
        listPlugins: async () => [
          {
            enabled: true,
            source: 'local',
            installedAt: 1,
            manifest: { id: 'broken', name: 'Broken', version: '1.0.0', permissions: ['ui:styles', 'ui:popover'] }
          },
          {
            enabled: true,
            source: 'local',
            installedAt: 2,
            manifest: { id: 'good', name: 'Good', version: '1.0.0', permissions: ['ui:styles', 'ui:popover'] }
          }
        ],
        readPluginBundle: async (id) => {
          if (id === 'broken') {
            return {
              stylesCss: '.broken { color: red; }',
              mainCode: `module.exports = async (ctx) => {
                ctx.registerPopoverAction({ id: 'leak', label: 'Leak', onTrigger: () => 'x' });
                throw new Error('onload boom');
              }`
            }
          }
          if (resolveSlow) await new Promise((r) => { resolveSlow = r })
          return {
            stylesCss: '.good { color: green; }',
            mainCode: `module.exports = (ctx) => { ctx.registerPopoverAction({ id: 'ok', label: 'OK', onTrigger: () => 'ok' }) }`
          }
        }
      }
    }

    const mgr = new PluginRuntimeManager()
    const snap = await mgr.reload({ safeMode: false, showToast: () => {} })
    assert.ok(snap.errors.broken?.includes('onload boom'))
    assert.deepEqual(snap.popoverActions.map((a) => a.id), ['good:ok'], 'failed plugin hooks are rolled back')
    assert.equal(appendedStyles.length, 1, 'failed plugin <style> is removed from document.head')
    assert.equal(appendedStyles[0].attrs['data-moonbeam-plugin-style'], 'good')

    resolveSlow = true
    const first = mgr.reload({ safeMode: false, showToast: () => {} })
    await new Promise((r) => setTimeout(r, 10))
    const releaseFirst = resolveSlow
    resolveSlow = null
    const second = await mgr.reload({ safeMode: true, showToast: () => {} })
    if (typeof releaseFirst === 'function') releaseFirst()
    await first
    assert.equal(mgr.getSnapshot().safeMode, true, 'newer reload wins over an earlier in-flight reload')
    assert.equal(second.popoverActions.length, 0)
    assert.equal(appendedStyles.length, 0, 'stale concurrent reload leaves no orphan <style>')
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDocument
    await server.close()
  }
})

test('Desktop settings clear legacy pluginSafeMode, SelectionPopover locks before async retrieval, and main process cleans up corrupt EPUB imports', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-misc-dev-'))
  try {
    const { SettingsStore } = await server.ssrLoadModule('/src/main/settings.ts')
    const settingsPath = path.join(root, 'settings.json')
    fs.writeFileSync(settingsPath, JSON.stringify({ pluginSafeMode: true }), 'utf8')
    const store = new SettingsStore(settingsPath)
    assert.equal(store.getPublicSettings().pluginSafeMode, false, 'legacy pluginSafeMode: true no longer locks plugins')

    const popover = fs.readFileSync(path.resolve('src/renderer/src/components/SelectionPopover.tsx'), 'utf8')
    const lockPos = popover.indexOf('const requestId = `pop-ask-')
    const searchPos = popover.indexOf('window.api.searchDocChunks(')
    assert.ok(lockPos > 0 && lockPos < searchPos, 'SelectionPopover locks activeReqRef before awaiting searchDocChunks')
    assert.ok(popover.includes('activeReqRef.current !== requestId'), 'SelectionPopover aborts stale follow-ups after await')

    const mainSrc = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8').replace(/\r\n/g, '\n')
    assert.ok(!mainSrc.includes("if ((permission as string) === 'local-fonts') return true\n      return true"),
      'permission check handler only grants local-fonts')
  } finally {
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Android audit fixes cover plugin permission prompts, cover bounds, PDF outline context, settings drafts, PDF find cleanup and bookshelf sort', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const pluginsSheet = read('src/mobile/components/MobilePluginsSheet.tsx')
  const permPos = pluginsSheet.indexOf('{renderPermConfirm()}')
  const detailPos = pluginsSheet.indexOf('{detailEntry ? (')
  assert.ok(permPos > 0 && permPos < detailPos, 'permission confirmation card renders above detail view too')
  assert.ok(pluginsSheet.includes('skippedPermCount'), 'update-all reports plugins skipped due to new permissions')

  const pluginStoreKt = read('android/app/src/main/java/com/moonbeam/reader/PluginStore.kt')
  assert.ok(pluginStoreKt.includes('if (!isPublicPluginAssetHost(url)) return null'))
  assert.ok(pluginStoreKt.includes('var overflow = false') && pluginStoreKt.includes('if (overflow) null'))

  const mobileReader = read('src/mobile/components/MobileReader.tsx')
  assert.ok(mobileReader.includes('window.api.getPdfOutlineContext(doc.id)'))
  assert.ok(mobileReader.includes('if (settings.pdfFitWidth && pdfFitZoom) setPdfZoom('))

  const mobileSettings = read('src/mobile/components/MobileSettings.tsx')
  assert.ok(mobileSettings.includes('p.apiKeyInput.trim().length > 0'))
  assert.ok(mobileSettings.includes('pluginRegistryUrl: registryUrlDraft.trim()'))

  const mobilePdf = read('src/mobile/components/MobilePdfReader.tsx')
  const clearQueryPos = mobilePdf.indexOf('if (!findQuery.trim()) {\n      setFindRects([])')
  const emptyLayerPos = mobilePdf.indexOf('if (!textLayerEl || !shell || textLayerEl.childNodes.length === 0) return')
  assert.ok(clearQueryPos > 0 && clearQueryPos < emptyLayerPos, 'clearing findQuery clears offscreen findRects first')

  const mobileShelf = read('src/mobile/components/MobileBookshelf.tsx')
  assert.ok(mobileShelf.includes('getOpenedTimestamp('), 'recent sort ranks unopened books behind opened ones')
})

test('Four-platform CI, typecheck, and Android Gradle config include mobile and APK verification', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const pkg = JSON.parse(read('package.json'))
  assert.ok(pkg.scripts.typecheck.includes('tsconfig.mobile.json'), 'npm run typecheck must check src/mobile')
  assert.ok(pkg.scripts['build:mobile'] && pkg.scripts['build:android'], 'package.json must expose build:mobile and build:android')
  assert.ok(fs.existsSync(path.resolve('tsconfig.mobile.json')))
  assert.ok(fs.existsSync(path.resolve('scripts/build-android.mjs')))

  const workflow = read('.github/workflows/build.yml')
  assert.ok(workflow.includes('target: android') && workflow.includes('script: build:android'))
  assert.ok(workflow.includes("if: matrix.target == 'linux-amd64'"), 'Linux .deb Docker test must not run on the Android matrix leg')
  assert.ok(workflow.includes('apksigner') && workflow.includes('assets/www/index.html'), 'CI must verify APK signature and WebView bundle')

  const appGradle = read('android/app/build.gradle.kts')
  assert.ok(appGradle.includes('../package.json'), 'Android versionName/versionCode must stay synced with package.json')
  assert.ok(appGradle.includes('signingConfigs.getByName("debug")'), 'CI builds without release secrets must still emit an installable signed APK')
})

test('P0 cache optimizations: stable replayKey, slim dedicated vision routing, and protocol cache hints with 400 fallback', async () => {
  const server = await createSettingsTestServer()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-p0-cache-'))
  const originalFetch = globalThis.fetch
  const calls = []
  try {
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { SettingsStore } = await server.ssrLoadModule('/src/main/settings.ts')
    const { LlmGateway } = await server.ssrLoadModule('/src/main/llm.ts')
    const { TutorChat } = await server.ssrLoadModule('/src/main/tutorChat.ts')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    const settings = new SettingsStore(path.join(root, 'settings.json'))
    const llm = new LlmGateway(settings, root)
    const tutor = new TutorChat(db, llm, settings)

    // 1) Incremental PDF batching in retrieval mode preserves replayKey (generation stays 1 across batches)
    db.insertDocument({
      id: 'pdf-doc',
      title: 'Paged PDF',
      format: 'pdf',
      fileHash: 'pdf-batch-stable-hash',
      filePath: 'files/paged.pdf'
    })
    db.appendPdfIndexBatch('pdf-doc', 1, Array.from({ length: 4 }, (_, idx) =>
      `第 ${idx + 1} 页内容：线性代数特征值与特征向量核心结论。`
    ), 10)

    // Also test outline change in full-text markdown doc leaves replayKey unchanged
    db.insertDocument({
      id: 'full-doc',
      title: 'Full Markdown Doc',
      format: 'md',
      fileHash: 'full-md-stable-hash',
      filePath: 'files/full.md',
      outlineMd: '# Old Outline'
    })
    const longFiller = '这是用于验证全量缓存前缀保持稳定的教学正文内容。'.repeat(20)
    db.replaceChunks('full-doc', [{ chunkIndex: 0, content: longFiller }])

    fs.mkdirSync(path.join(root, 'captures'), { recursive: true })
    const imgPath = 'captures/snap.png'
    fs.writeFileSync(path.join(root, imgPath), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    ))

    settings.saveSettings({
      activeProviderId: 'openai',
      modelProviders: [
        { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', fastModel: 'gpt-4o-mini', apiKey: 'sk-main', builtin: true },
        { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4', fastModel: 'anthropic/claude-sonnet-4', visionModel: 'anthropic/claude-sonnet-4', apiKey: 'sk-vision', builtin: true }
      ],
      visionProviderId: 'openrouter',
      visionModelOverride: 'anthropic/claude-sonnet-4'
    })

    let failOpenRouterCacheControlOnce = true
    let failOpenAiPromptCacheKeyOnce = true
    globalThis.fetch = async (url, init) => {
      const target = String(url)
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      calls.push({ url: target, body })

      if (target.startsWith('https://api.openai.com/') && body.prompt_cache_key && failOpenAiPromptCacheKeyOnce) {
        failOpenAiPromptCacheKeyOnce = false
        return new Response(JSON.stringify({ error: { message: 'Unknown parameter: prompt_cache_key' } }), { status: 400 })
      }
      if (target.startsWith('https://openrouter.ai/') && failOpenRouterCacheControlOnce) {
        const hasCacheControl = Array.isArray(body.messages) && body.messages.some((m) =>
          Array.isArray(m.content) && m.content.some((p) => p.cache_control)
        )
        if (hasCacheControl) {
          failOpenRouterCacheControlOnce = false
          return new Response(JSON.stringify({ error: { message: 'cache_control is not supported on this route' } }), { status: 400 })
        }
      }

      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"收到。"}}]}\n\n'))
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        }
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }

    const noopEmit = () => {}

    // PDF batch 1 (4/10 pages indexed)
    const pdfSess = db.createChatSession('pdf-doc', 'PDF Test')
    await tutor.start({
      requestId: 'pdf-1', sessionId: pdfSess.id, question: '第1页讲什么？', includeFullText: false
    }, noopEmit)
    assert.equal(db.getTutorReplay(pdfSess.id)?.generation, 1)

    // PDF batch 2 (8/10 pages indexed, still retrieval mode) -> replayKey stays stable, generation remains 1
    db.appendPdfIndexBatch('pdf-doc', 5, Array.from({ length: 4 }, (_, idx) =>
      `第 ${idx + 5} 页内容：矩阵相似对角化与正交矩阵。`
    ), 10)
    await tutor.start({
      requestId: 'pdf-2', sessionId: pdfSess.id, question: '继续总结第1页？', includeFullText: false
    }, noopEmit)
    assert.equal(db.getTutorReplay(pdfSess.id)?.generation, 1, 'incremental PDF batching in retrieval mode preserves TutorReplay generation')

    // Check OpenAI sent prompt_cache_key first, got 400, fell back cleanly without prompt_cache_key on retry and subsequent call
    assert.ok(calls[0].body.prompt_cache_key, 'first OpenAI request includes prompt_cache_key')
    assert.equal(calls[1].body.prompt_cache_key, undefined, '400 retry strips unsupported prompt_cache_key')
    assert.equal(calls[2].body.prompt_cache_key, undefined, 'subsequent OpenAI call skips cached unsupported prompt_cache_key')

    // Full-text doc: Turn 1 (text) -> outlineMd mutates -> Turn 2 (dedicated vision image) -> Turn 3 (text follow-up)
    const fullSess = db.createChatSession('full-doc', 'Full + Vision')
    await tutor.start({
      requestId: 'full-1', sessionId: fullSess.id, question: '概括全文要点。', includeFullText: true
    }, noopEmit)
    const genAfterT1 = db.getTutorReplay(fullSess.id)?.generation
    assert.equal(genAfterT1, 1)
    const t1Call = calls[calls.length - 1]
    assert.ok(JSON.stringify(t1Call.body.messages).includes('教学正文内容'), 'Turn 1 includes full text on main model')

    // Mutate outlineMd while in full mode (must not bust full-mode replayKey)
    db.updateOutline('full-doc', '# Updated Outline')

    const callCountBeforeVision = calls.length
    await tutor.start({
      requestId: 'full-2-vision', sessionId: fullSess.id, question: '图里公式是什么意思？',
      imagePath: imgPath, includeFullText: true
    }, noopEmit)

    const visionCalls = calls.slice(callCountBeforeVision)
    assert.equal(visionCalls.length, 2, 'OpenRouter Claude received cache_control first, then retried after 400 fallback')
    assert.ok(visionCalls[0].url.startsWith('https://openrouter.ai/api/v1/'), 'dedicated vision turn calls configured OpenRouter endpoint')
    assert.ok(
      visionCalls[0].body.messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.cache_control?.type === 'ephemeral')),
      'OpenRouter Claude sends cache_control: ephemeral'
    )
    assert.ok(
      visionCalls[1].body.messages.every((m) => !Array.isArray(m.content) || m.content.every((p) => !p.cache_control)),
      'fallback strips cache_control blocks cleanly'
    )
    assert.ok(typeof visionCalls[1].body.messages[0].content === 'string', 'fallback keeps system message as plain string')
    assert.ok(visionCalls[1].body.messages[0].content.length < 1500, 'dedicated vision turn sends slim prompt without full-document dump')
    assert.ok(!JSON.stringify(visionCalls[1].body.messages).includes(longFiller), 'dedicated vision call does not resend full body filler')
    assert.equal(db.getTutorReplay(fullSess.id)?.generation, genAfterT1, 'dedicated vision turn reuses main-model TutorReplay')

    // Turn 3 text back on main model keeps exact Turn 1 message prefix
    await tutor.start({
      requestId: 'full-3-text', sessionId: fullSess.id, question: '基于上一条继续扩展', includeFullText: true
    }, noopEmit)
    const t3Call = calls[calls.length - 1]
    assert.equal(db.getTutorReplay(fullSess.id)?.generation, genAfterT1, 'Turn 3 reuses main TutorReplay even after outline update and dedicated vision turn')
    assert.deepEqual(
      t3Call.body.messages.slice(0, t1Call.body.messages.length),
      t1Call.body.messages,
      'Turn 3 keeps byte-identical Turn 1 prefix on main model'
    )
    assert.ok(
      t3Call.body.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('图里公式是什么意思？')),
      'Turn 3 retains the Turn 2 question context cleanly without base64'
    )
    assert.ok(!JSON.stringify(t3Call.body.messages).includes('data:image/'), 'Turn 3 never sends base64 image data to text model')

    db.close()
  } finally {
    globalThis.fetch = originalFetch
    await server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('P1 cache optimizations: popover stable system prefix, LRU translation cache, and Android tutor replay wiring', async () => {
  const server = await createSettingsTestServer()
  let buildPopoverFollowupMessages
  let buildTranslationCacheKey
  let getCachedTranslation
  let setCachedTranslation
  let clearTranslationCache
  try {
    ;({ buildPopoverFollowupMessages } = await server.ssrLoadModule('/src/renderer/src/engine/prompts.ts'))
    ;({
      buildTranslationCacheKey,
      getCachedTranslation,
      setCachedTranslation,
      clearTranslationCache
    } = await server.ssrLoadModule('/src/renderer/src/engine/translationCache.ts'))
  } finally {
    await server.close()
  }

  // 1) Popover follow-up keeps system message byte-identical while moving retrievedChunks to user message
  const msgSetA = buildPopoverFollowupMessages({
    docTitle: 'Attention Is All You Need',
    quote: 'Scaled Dot-Product Attention',
    turns: [{ role: 'user', content: '解释这一段' }, { role: 'assistant', content: '这是缩放点积注意力。' }],
    question: '为什么除以 sqrt(d_k)?',
    retrievedChunks: [{ index: 1, content: 'chunk-A', pageNumber: 3 }]
  })
  const msgSetB = buildPopoverFollowupMessages({
    docTitle: 'Attention Is All You Need',
    quote: 'Scaled Dot-Product Attention',
    turns: [
      { role: 'user', content: '解释这一段' },
      { role: 'assistant', content: '这是缩放点积注意力。' },
      { role: 'user', content: '为什么除以 sqrt(d_k)?' },
      { role: 'assistant', content: '防止内积方差过大导致 softmax 梯度消失。' }
    ],
    question: 'Multi-Head 呢？',
    retrievedChunks: [{ index: 2, content: 'chunk-B', pageNumber: 4 }]
  })
  assert.equal(msgSetA[0].role, 'system')
  assert.equal(msgSetA[0].content, msgSetB[0].content, 'popover follow-up keeps system prompt byte-identical across turns')
  assert.ok(!msgSetA[0].content.includes('chunk-A'), 'system prompt excludes per-turn retrieved chunks')
  assert.ok(msgSetA[msgSetA.length - 1].content.includes('chunk-A'), 'final user message carries turn-specific chunks')
  assert.ok(msgSetB[msgSetB.length - 1].content.includes('chunk-B'), 'second turn final user message carries updated chunks')

  // 2) LRU translation cache hit, normalization, and 200-entry bound
  const originalLocalStorage = globalThis.localStorage
  const backing = new Map()
  globalThis.localStorage = {
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => { backing.set(k, String(v)) },
    removeItem: (k) => { backing.delete(k) }
  }
  try {
    clearTranslationCache()
    const key1 = buildTranslationCacheKey({ docId: 'd1', quote: 'Hello   world', surrounding: 'Context A', customPrompt: '' })
    const key1Same = buildTranslationCacheKey({ docId: 'd1', quote: 'Hello world', surrounding: 'Context   A', customPrompt: '' })
    const keyOtherPrompt = buildTranslationCacheKey({ docId: 'd1', quote: 'Hello world', surrounding: 'Context A', customPrompt: '直译' })
    assert.equal(key1, key1Same, 'translation cache key normalizes whitespace')
    assert.notEqual(key1, keyOtherPrompt, 'translation cache key varies with customPrompt')
    assert.equal(getCachedTranslation(key1), null)
    setCachedTranslation(key1, '你好，世界')
    assert.equal(getCachedTranslation(key1), '你好，世界')

    // Fill 205 entries -> key1 should be retained if touched, oldest untouched evicted at 200 cap
    for (let i = 0; i < 205; i += 1) {
      const k = buildTranslationCacheKey({ docId: 'd1', quote: `Sentence ${i}` })
      setCachedTranslation(k, `译文 ${i}`)
      if (i === 190) getCachedTranslation(key1) // refresh key1 recency
    }
    assert.equal(getCachedTranslation(key1), '你好，世界', 'LRU touch keeps hot entry alive')
    assert.equal(getCachedTranslation(buildTranslationCacheKey({ docId: 'd1', quote: 'Sentence 0' })), null, 'oldest entry evicted past 200 items')
    assert.equal(getCachedTranslation(buildTranslationCacheKey({ docId: 'd1', quote: 'Sentence 204' })), '译文 204')
  } finally {
    clearTranslationCache()
    if (originalLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalLocalStorage
  }

  // 3) Popover UI & Android native DB/LLM wiring checks
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const desktopPopover = read('src/renderer/src/components/SelectionPopover.tsx')
  assert.ok(desktopPopover.includes('getCachedTranslation(cacheKey)') && desktopPopover.includes('setCachedTranslation('))
  assert.ok(desktopPopover.includes('alreadyDescribedImage'), 'desktop popover skips resending image after first answer')

  const mobileBar = read('src/mobile/components/MobileSelectionBar.tsx')
  assert.ok(mobileBar.includes('getCachedTranslation(cacheKey)') && mobileBar.includes('setCachedTranslation('))
  assert.ok(mobileBar.includes('alreadyDescribedImage'), 'mobile selection bar skips resending image after first answer')

  const dbKt = read('android/app/src/main/java/com/moonbeam/reader/LibraryDatabase.kt')
  assert.ok(dbKt.includes('SQLiteOpenHelper(context, File(rootDir, "library.db").absolutePath, null, 3)') && dbKt.includes('tutor_replays'))
  assert.ok(dbKt.includes('fun getTutorReplay(') && dbKt.includes('fun saveTutorReplay(') && dbKt.includes('fun deleteTutorReplay('))

  const llmKt = read('android/app/src/main/java/com/moonbeam/reader/LlmClient.kt')
  assert.ok(llmKt.includes('db.getTutorReplay(sessionId)') && llmKt.includes('db.saveTutorReplay('))
  assert.ok(llmKt.includes('cache_control') && llmKt.includes('prompt_cache_key'))
  assert.ok(llmKt.includes('unsupportedPromptCacheKeyUrls') && llmKt.includes('unsupportedCacheControlKeys'))
  assert.ok(llmKt.includes('if (useDedicatedVision && visionCfg != null)'), 'Android Tutor routes vision turns with slim prompt')
})

test('#73 CI manifest embeds sha256 checksums and updater selects platform auto-update assets', async () => {
  const { createHash } = await import('node:crypto')
  const { buildUpdateManifest, computeFileSha256, packageNames } = await import('../scripts/ci-packages.mjs')
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-sha-'))
  try {
    const sampleFile = path.join(tmpDir, 'sample.bin')
    fs.writeFileSync(sampleFile, 'moonbeam-update-payload')
    const expectedHash = createHash('sha256').update('moonbeam-update-payload').digest('hex')
    assert.equal(computeFileSha256(sampleFile), expectedHash)

    const version = '1.0.8'
    const tag = `v${version}`
    const targets = ['windows-x64', 'macos-arm64', 'macos-x64', 'linux-amd64', 'android']
    const names = targets.flatMap((t) => packageNames(t, version))
    const checksums = Object.fromEntries(names.map((n) => [n, expectedHash]))
    const assets = names.map((name) => ({ name, size: 2048, state: 'uploaded' }))
    const manifest = buildUpdateManifest({ tagName: tag, name: `MoonBeam ${tag}`, body: 'notes', assets }, version, 'yelle233/MoonBeam', { checksums })
    assert.equal(manifest.assets.length, 7)
    for (const item of manifest.assets) {
      assert.equal(item.sha256, expectedHash, `${item.name} must carry sha256`)
    }

    const { selectAutoUpdateAsset, selectPlatformReleaseAsset, checkLatestRelease } = await server.ssrLoadModule('/src/main/updater.ts')
    assert.equal(selectPlatformReleaseAsset(manifest.assets, 'darwin', 'arm64')?.name, 'MoonBeam-1.0.8-macos-arm64.dmg')
    assert.equal(selectAutoUpdateAsset(manifest.assets, 'darwin', 'arm64')?.name, 'MoonBeam-1.0.8-macos-arm64.zip')
    assert.equal(selectAutoUpdateAsset(manifest.assets, 'darwin', 'x64')?.name, 'MoonBeam-1.0.8-macos-x64.zip')
    assert.equal(selectAutoUpdateAsset(manifest.assets, 'win32', 'x64')?.name, 'MoonBeam-1.0.8-windows-x64.exe')
    assert.equal(selectAutoUpdateAsset(manifest.assets, 'linux', 'x64')?.name, 'MoonBeam-1.0.8-linux-amd64.deb')
    assert.equal(selectAutoUpdateAsset(manifest.assets, 'android', 'arm64')?.name, 'MoonBeam-1.0.8-android.apk')
    assert.equal(selectAutoUpdateAsset(manifest.assets, 'darwin', 'arm64')?.sha256, expectedHash)

    const checked = await checkLatestRelease({
      currentVersion: '1.0.7',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: async (url, init) => {
        if (init?.method === 'HEAD') {
          const resp = new Response(null, { status: 200 })
          Object.defineProperty(resp, 'url', { value: 'https://github.com/yelle233/MoonBeam/releases/tag/v1.0.8' })
          return resp
        }
        assert.ok(String(url).endsWith('/download/v1.0.8/latest.json'))
        return new Response(JSON.stringify(manifest), { status: 200 })
      }
    })
    assert.equal(checked.status, 'update-available')
    assert.equal(checked.asset?.name, 'MoonBeam-1.0.8-macos-arm64.dmg')
    assert.equal(checked.installAsset?.name, 'MoonBeam-1.0.8-macos-arm64.zip')
    assert.equal(checked.installAsset?.sha256, expectedHash)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    await server.close()
  }
})

test('#73 DesktopUpdateInstaller validates URLs, streams with sha256 check, handles cancel, and builds native install flows', async () => {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-upd-'))
  try {
    const {
      DesktopUpdateInstaller,
      isAllowedUpdateDownloadUrl,
      sanitizeUpdateFileName,
      resolveMacAppBundlePath,
      buildLinuxDebInstallScript,
      buildMacAtomicSwapScript,
      buildMacAdminOsascriptArgs,
      buildWindowsInstallScript
    } = await server.ssrLoadModule('/src/main/updateInstaller.ts')

    assert.equal(isAllowedUpdateDownloadUrl('https://github.com/yelle233/MoonBeam/releases/download/v1.0.8/MoonBeam-1.0.8-linux-amd64.deb'), true)
    assert.equal(isAllowedUpdateDownloadUrl('http://github.com/yelle233/MoonBeam/releases/download/v1.0.8/x.deb'), false)
    assert.equal(isAllowedUpdateDownloadUrl('https://evil.example.com/MoonBeam-1.0.8-linux-amd64.deb'), false)
    assert.equal(sanitizeUpdateFileName('MoonBeam-1.0.8-linux-amd64.deb'), 'MoonBeam-1.0.8-linux-amd64.deb')
    assert.equal(sanitizeUpdateFileName('../evil.deb'), null)
    assert.equal(sanitizeUpdateFileName('MoonBeam-1.0.8.sh'), null)

    assert.deepEqual(resolveMacAppBundlePath('/Applications/MoonBeam.app/Contents/MacOS/MoonBeam'), {
      targetApp: '/Applications/MoonBeam.app',
      isTranslocatedOrReadOnly: false
    })
    assert.deepEqual(resolveMacAppBundlePath('/Volumes/MoonBeam 1.0.7/MoonBeam.app/Contents/MacOS/MoonBeam'), {
      targetApp: '/Applications/MoonBeam.app',
      isTranslocatedOrReadOnly: true
    })
    assert.deepEqual(resolveMacAppBundlePath('/private/var/folders/xx/AppTranslocation/abc/d/MoonBeam.app/Contents/MacOS/MoonBeam'), {
      targetApp: '/Applications/MoonBeam.app',
      isTranslocatedOrReadOnly: true
    })

    const linuxScript = buildLinuxDebInstallScript()
    assert.ok(linuxScript.includes('sha256sum') && linuxScript.includes('dpkg -i --no-triggers') && linuxScript.includes('apt-get install -y --reinstall') && linuxScript.includes('dpkg-query'))
    assert.ok(buildMacAtomicSwapScript().includes('moonbeam-old') && buildMacAtomicSwapScript().includes('com.apple.quarantine'))
    assert.ok(buildMacAdminOsascriptArgs('/tmp/s.sh', '/tmp/a.app', '/Applications/MoonBeam.app').some((a) => a.includes('with administrator privileges')))
    assert.ok(buildWindowsInstallScript().includes('Start-Process') && buildWindowsInstallScript().includes('/S'))

    // Real streaming download with progress + sha256 verification
    const { createHash } = await import('node:crypto')
    const payload = Buffer.from('A'.repeat(65536) + 'B'.repeat(65536))
    const goodSha = createHash('sha256').update(payload).digest('hex')
    const phases = []
    let quitCalled = false
    const spawned = []
    const ran = []

    const installer = new DesktopUpdateInstaller({
      platform: 'linux',
      execPath: '/opt/MoonBeam/moonbeam',
      pid: 4242,
      updatesDir: tmpDir,
      allowDownloadUrl: () => true,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(payload.subarray(0, 65536))
              controller.enqueue(payload.subarray(65536))
              controller.close()
            }
          }),
          { status: 200, headers: { 'content-length': String(payload.length) } }
        ),
      spawnImpl: (cmd, args, opts) => {
        spawned.push({ cmd, args, opts })
        return { unref() {} }
      },
      runCommandImpl: async (cmd, args) => {
        ran.push({ cmd, args })
        if (ran.length === 1) return { code: 126, stdout: '', stderr: 'Request dismissed' }
        return { code: 0, stdout: 'ok', stderr: '' }
      },
      prepareForQuit: () => { quitCalled = true },
      onStateChange: (st) => { phases.push(st.phase) }
    })

    // Bad SHA-256 must fail and leave no file
    const badRes = await installer.download({
      name: 'MoonBeam-1.0.8-linux-amd64.deb',
      url: 'https://example.invalid/bad.deb',
      size: payload.length,
      sha256: '0'.repeat(64)
    }, '1.0.8')
    assert.equal(badRes.phase, 'error')
    assert.match(badRes.error, /SHA-256/)
    assert.equal(fs.existsSync(path.join(tmpDir, 'MoonBeam-1.0.8-linux-amd64.deb')), false)

    // Valid SHA-256 downloads cleanly to ready
    const okRes = await installer.download({
      name: 'MoonBeam-1.0.8-linux-amd64.deb',
      url: 'https://example.invalid/good.deb',
      size: payload.length,
      sha256: goodSha
    }, '1.0.8')
    assert.equal(okRes.phase, 'ready')
    assert.equal(okRes.percent, 100)
    assert.ok(phases.includes('downloading') && phases.includes('verifying') && phases.includes('ready'))

    // Linux pkexec cancel keeps app running & returns to ready state
    const canceled = await installer.install()
    assert.equal(canceled.ok, false)
    assert.equal(canceled.canceled, true)
    assert.equal(quitCalled, false)
    assert.equal(installer.getState().phase, 'ready')

    // Linux pkexec success spawns unprivileged relaunch helper and quits
    const installed = await installer.install()
    assert.equal(installed.ok, true)
    assert.equal(ran[1].cmd, 'pkexec')
    assert.equal(ran[1].args[3], goodSha)
    assert.equal(spawned[0].cmd, '/bin/sh')
    assert.equal(quitCalled, true)

    // macOS osascript cancel keeps app open without quitting
    let macQuit = false
    const macDir = path.join(tmpDir, 'mac')
    fs.mkdirSync(macDir, { recursive: true })
    const fakeZip = path.join(macDir, 'MoonBeam-1.0.8-macos-arm64.zip')
    fs.writeFileSync(fakeZip, payload)
    const macInstaller = new DesktopUpdateInstaller({
      platform: 'darwin',
      execPath: '/Applications/MoonBeam.app/Contents/MacOS/MoonBeam',
      pid: 5151,
      updatesDir: macDir,
      allowDownloadUrl: () => true,
      fetchImpl: async () => new Response(payload, { status: 200 }),
      runCommandImpl: async (cmd, args) => {
        if (cmd === 'ditto') {
          fs.mkdirSync(path.join(args[3], 'MoonBeam.app'), { recursive: true })
          return { code: 0, stdout: '', stderr: '' }
        }
        if (cmd === 'codesign') return { code: 0, stdout: '', stderr: '' }
        if (cmd === 'osascript' || cmd === '/bin/sh') {
          return { code: 1, stdout: '', stderr: 'User canceled. (-128)' }
        }
        return { code: 0, stdout: '', stderr: '' }
      },
      prepareForQuit: () => { macQuit = true }
    })
    await macInstaller.download({
      name: 'MoonBeam-1.0.8-macos-arm64.zip',
      url: 'https://example.invalid/mac.zip',
      size: payload.length,
      sha256: goodSha
    }, '1.0.8')
    // Non-writable /Applications triggers osascript; if running in an environment where /Applications is missing,
    // swap returns canceled or error without quitting.
    const macRes = await macInstaller.install()
    assert.equal(macRes.ok, false)
    assert.equal(macQuit, false)

    // Windows NSIS install spawns detached PowerShell helper and quits
    let winQuit = false
    const winSpawned = []
    const winDir = path.join(tmpDir, 'win')
    fs.mkdirSync(winDir, { recursive: true })
    const fakeExe = path.join(winDir, 'MoonBeam-1.0.8-windows-x64.exe')
    fs.writeFileSync(fakeExe, payload)
    const winInstaller = new DesktopUpdateInstaller({
      platform: 'win32',
      execPath: 'C:\\Users\\test\\AppData\\Local\\Programs\\MoonBeam\\MoonBeam.exe',
      pid: 6161,
      updatesDir: winDir,
      allowDownloadUrl: () => true,
      fetchImpl: async () => new Response(payload, { status: 200 }),
      spawnImpl: (cmd, args, opts) => {
        winSpawned.push({ cmd, args, opts })
        return { unref() {} }
      },
      prepareForQuit: () => { winQuit = true }
    })
    await winInstaller.download({
      name: 'MoonBeam-1.0.8-windows-x64.exe',
      url: 'https://example.invalid/win.exe',
      size: payload.length,
      sha256: goodSha
    }, '1.0.8')
    const winRes = await winInstaller.install()
    assert.equal(winRes.ok, true)
    assert.equal(winQuit, true)
    assert.equal(winSpawned[0].cmd, 'powershell.exe')
    assert.ok(winSpawned[0].args.includes('-ParentPid') && winSpawned[0].args.includes('6161'))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    await server.close()
  }
})

test('#73 Android APK updater, FileProvider permissions, and desktop/mobile update UI are wired', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  assert.ok(manifest.includes('android.permission.REQUEST_INSTALL_PACKAGES'))
  assert.ok(manifest.includes('androidx.core.content.FileProvider'))
  assert.ok(manifest.includes('@xml/update_file_paths'))
  assert.ok(read('android/app/src/main/res/xml/update_file_paths.xml').includes('path="updates/"'))

  const appUpdater = read('android/app/src/main/java/com/moonbeam/reader/AppUpdater.kt')
  assert.ok(appUpdater.includes('SHA-256') && appUpdater.includes('canRequestPackageInstalls') && appUpdater.includes('FileProvider.getUriForFile'))
  assert.ok(appUpdater.includes('ACTION_MANAGE_UNKNOWN_APP_SOURCES') && appUpdater.includes('application/vnd.android.package-archive'))

  const mainAct = read('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt')
  assert.ok(mainAct.includes('"app:download-update"') && mainAct.includes('"app:install-update"') && mainAct.includes('"app:cancel-update-download"') && mainAct.includes('"app:get-update-state"'))

  const bridge = read('src/mobile/nativeBridge.ts')
  assert.ok(bridge.includes("'app:update-state'") && bridge.includes("'app:download-update'") && bridge.includes("'app:install-update'"))

  const desktopSettings = read('src/renderer/src/components/SettingsModal.tsx')
  assert.ok(desktopSettings.includes('downloadUpdate') && desktopSettings.includes('installDownloadedUpdate') && desktopSettings.includes('安装并重启'))

  const mobileSettings = read('src/mobile/components/MobileSettings.tsx')
  assert.ok(mobileSettings.includes('downloadUpdate') && mobileSettings.includes('installDownloadedUpdate') && mobileSettings.includes('立即安装'))
})

test('#72 Android settings remove manual Save button and persist all edits immediately with debounce and flush', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const mobileSettings = read('src/mobile/components/MobileSettings.tsx')
  assert.ok(!mobileSettings.includes('<span>保存设置</span>'), 'top-right manual save button must be removed')
  assert.ok(!mobileSettings.includes('handleSaveAll'), 'legacy batch save handler must be removed')
  assert.ok(mobileSettings.includes('persistPatch') && mobileSettings.includes('scheduleSave') && mobileSettings.includes('flushAllPending'))
  assert.ok(mobileSettings.includes("window.addEventListener('pagehide', flushAllPending)"))
  assert.ok(mobileSettings.includes("document.addEventListener('visibilitychange'"))
  assert.ok(mobileSettings.includes('persistPatch({ activeProviderId: p.id })'))
  assert.ok(mobileSettings.includes('persistPatch({ searchProvider: next })'))
  assert.ok(mobileSettings.includes('persistPatch({ customPrompts: nextPrompts })'))
  assert.ok(mobileSettings.includes("onBlur={() => flushKey('provider-base-url')}"))

  const mobileApp = read('src/mobile/MobileApp.tsx')
  assert.ok(mobileApp.includes('settingsSaveChainRef'), 'MobileApp must serialize settings saves')
  assert.ok(!mobileApp.includes("showToast('设置已保存')"), 'silent auto-save must not spam save toast')
})
