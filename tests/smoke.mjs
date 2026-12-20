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

function transpileToDataUrl(fileUrl, cache = new Map()) {
  if (cache.has(fileUrl.href)) return cache.get(fileUrl.href)
  const source = fs.readFileSync(fileUrl, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  })
  const rewritten = outputText.replace(/(from\s+['"])(\.\.?\/[^'"]+)(['"])/g, (_, pre, spec, post) => {
    const target = new URL(spec.endsWith('.ts') ? spec : `${spec}.ts`, fileUrl)
    return `${pre}${transpileToDataUrl(target, cache)}${post}`
  })
  const url = `data:text/javascript;base64,${Buffer.from(rewritten).toString('base64')}`
  cache.set(fileUrl.href, url)
  return url
}

async function importTypeScript(relativePath) {
  return import(transpileToDataUrl(new URL(relativePath, import.meta.url)))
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
    const result = await importLocalFiles([noteA], db, {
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
    const result = await importLocalFiles([epubPath], db, pathsObj)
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
    const result2 = await importLocalFiles([epub2Path], db, pathsObj)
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

test('KaTeX extensible SVG and matrix delimiters keep their SVG geometry and are not restyled by prose (#83, #84)', async () => {
  const server = await createSettingsTestServer()
  try {
    const { renderMarkdownWithMath } = await server.ssrLoadModule('/src/renderer/src/engine/docParser.ts')
    const formulas = [
      String.raw`\sqrt{x^2 + 1}`,
      String.raw`\widehat{abc}`,
      String.raw`\overrightarrow{AB}`,
      String.raw`\overbrace{a+b}`,
      String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \\ 5 & 6 \end{pmatrix}`,
      String.raw`\begin{bmatrix} a & b \\ c & d \\ e & f \end{bmatrix}`,
      String.raw`\begin{cases} x & x > 0 \\ -x & x \le 0 \end{cases}`
    ]
    let svgTotal = 0
    for (const tex of formulas) {
      const html = renderMarkdownWithMath(`$$\n${tex}\n$$\n`)
      const raw = katex.renderToString(tex, { displayMode: true })
      for (const pattern of [/<svg\b/g, /<path\b/g, /viewBox="/g]) {
        assert.equal(count(html, pattern), count(raw, pattern), `${tex} keeps ${pattern.source} after sanitization`)
      }
      svgTotal += count(html, /<svg\b/g)
      assert.ok(html.includes('height:') && html.includes('top:'), `${tex} keeps KaTeX vertical layout styles`)
    }
    assert.ok(svgTotal > 0, 'extensible KaTeX formulas render SVG')
  } finally {
    await server.close()
  }
})

test('Prose SVG rules exclude KaTeX SVG and KaTeX SVG geometry is restored in every stylesheet (#83, #84)', () => {
  const globalCss = fs.readFileSync(path.resolve('src/renderer/src/styles/global.css'), 'utf8')
  const paperCss = fs.readFileSync(path.resolve('src/renderer/src/styles/paper.css'), 'utf8')
  const mobileCss = fs.readFileSync(path.resolve('src/mobile/styles/mobile.css'), 'utf8')

  assert.ok(globalCss.includes('.prose-paper svg:not(.katex svg)'), '#83 global prose svg rule excludes KaTeX svg')
  assert.ok(!/\.prose-paper svg\s*\{/.test(globalCss), '#83 global prose svg rule must not match KaTeX svg')
  const mobileProseSvgIndex = mobileCss.indexOf('.m-flow-stage .prose-paper svg {')
  const mobileKatexSvgIndex = mobileCss.indexOf('.m-flow-stage .prose-paper .katex svg {')
  assert.ok(mobileProseSvgIndex !== -1, '#84 mobile prose svg rule exists (CSS2 selector for Android 8.0 WebView)')
  assert.ok(mobileKatexSvgIndex > mobileProseSvgIndex, '#84 mobile .katex svg restoration follows the prose svg rule')

  const ruleBodies = (css, selector) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, sel]) => sel.includes(selector))
    .map(([, , body]) => body)
    .join('\n')
  const paperSvg = ruleBodies(paperCss, '.katex svg')
  for (const declaration of ['max-width: none', 'height: inherit', 'margin: 0']) {
    assert.ok(paperSvg.includes(declaration), `#83 paper.css restores ${declaration} on .katex svg`)
  }
  assert.ok(ruleBodies(paperCss, '.katex *').includes('box-sizing: content-box'), '#83 paper.css restores content-box on .katex *')
  const mobileSvg = ruleBodies(mobileCss, '.m-flow-stage .prose-paper .katex svg')
  for (const declaration of ['max-width: none', 'height: inherit', 'margin: 0']) {
    assert.ok(mobileSvg.includes(declaration), `#84 mobile.css restores ${declaration} on .katex svg`)
  }
})

function seedMoonBeamDataDir(root, LibraryDatabase, label) {
  fs.mkdirSync(path.join(root, 'files'), { recursive: true })
  fs.mkdirSync(path.join(root, 'captures'), { recursive: true })
  fs.mkdirSync(path.join(root, 'exports'), { recursive: true })
  fs.mkdirSync(path.join(root, 'plugins', 'sample-plugin'), { recursive: true })
  fs.writeFileSync(path.join(root, 'files', 'paper.pdf'), `%PDF-1.4 ${label}`)
  fs.writeFileSync(path.join(root, 'captures', 'cap.png'), Buffer.from([137, 80, 78, 71, label.length]))
  fs.writeFileSync(path.join(root, 'exports', 'notes.md'), `# ${label}`)
  fs.writeFileSync(path.join(root, 'plugins', 'sample-plugin', 'manifest.json'), JSON.stringify({ id: 'sample-plugin' }))
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ theme: 'dark', label }))
  const db = new LibraryDatabase(path.join(root, 'library.db'), root)
  db.insertDocument({ id: `doc-${label}`, title: `Doc ${label}`, format: 'pdf', filePath: 'files/paper.pdf', fileHash: `hash-${label}` })
  db.createNote({ docId: `doc-${label}`, quoteText: 'quoted', contentMd: `note ${label}`, imagePath: 'captures/cap.png' })
  return db
}

test('Data directory pointer resolves default, custom, and env override precedence and resets cleanly (#81)', async () => {
  const server = await createSettingsTestServer()
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-datadir-pointer-'))
  const saved = { moon: process.env.MOONBEAM_DATA_DIR, bandu: process.env.BANDU_DATA_DIR }
  delete process.env.MOONBEAM_DATA_DIR
  delete process.env.BANDU_DATA_DIR
  try {
    const paths = await server.ssrLoadModule('/src/main/paths.ts')
    const defaultDir = path.join(base, 'MoonBeam')
    const customDir = path.join(base, 'external', 'MoonBeamData')
    const pointer = paths.getBootstrapConfigPath(defaultDir)
    assert.equal(path.basename(pointer), 'data-dir.json')
    assert.equal(paths.readConfiguredDataDir(defaultDir), null)
    assert.deepEqual(paths.resolveDataDir(defaultDir), { rootDir: defaultDir, defaultDir, isCustom: false, isEnvOverride: false })

    paths.writeConfiguredDataDir(customDir, defaultDir)
    assert.equal(paths.readConfiguredDataDir(defaultDir), path.resolve(customDir))
    assert.deepEqual(paths.resolveDataDir(defaultDir), {
      rootDir: path.resolve(customDir), defaultDir, isCustom: true, isEnvOverride: false
    })

    process.env.MOONBEAM_DATA_DIR = path.join(base, 'env-dir')
    assert.deepEqual(paths.resolveDataDir(defaultDir), {
      rootDir: path.join(base, 'env-dir'), defaultDir, isCustom: true, isEnvOverride: true, envVarName: 'MOONBEAM_DATA_DIR'
    })
    delete process.env.MOONBEAM_DATA_DIR
    process.env.BANDU_DATA_DIR = path.join(base, 'bandu-dir')
    assert.equal(paths.resolveDataDir(defaultDir).envVarName, 'BANDU_DATA_DIR')
    delete process.env.BANDU_DATA_DIR

    paths.writeConfiguredDataDir(null, defaultDir)
    assert.equal(fs.existsSync(pointer), false)
    assert.equal(paths.resolveDataDir(defaultDir).rootDir, defaultDir)

    fs.mkdirSync(defaultDir, { recursive: true })
    fs.writeFileSync(pointer, '{ corrupt')
    assert.equal(paths.readConfiguredDataDir(defaultDir), null)
    fs.writeFileSync(pointer, JSON.stringify({ dataDir: 'relative/dir' }))
    assert.equal(paths.readConfiguredDataDir(defaultDir), null)
    paths.writeConfiguredDataDir(defaultDir, defaultDir)
    assert.equal(fs.existsSync(pointer), false)
  } finally {
    if (saved.moon === undefined) delete process.env.MOONBEAM_DATA_DIR
    else process.env.MOONBEAM_DATA_DIR = saved.moon
    if (saved.bandu === undefined) delete process.env.BANDU_DATA_DIR
    else process.env.BANDU_DATA_DIR = saved.bandu
    await server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('Data directory target inspection rejects unsafe or non-empty targets and accepts clean folders (#81)', async () => {
  const { inspectDataDirTarget } = await importTypeScript('../src/main/dataDirMigration.ts')
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-datadir-inspect-'))
  try {
    const currentDir = path.join(base, 'current')
    fs.mkdirSync(currentDir)
    fs.writeFileSync(path.join(currentDir, 'library.db'), 'x'.repeat(64))
    const defaultDir = path.join(base, 'default')
    const reject = (overrides, pattern) => {
      const result = inspectDataDirTarget({ currentDir, defaultDir, targetDir: '', ...overrides })
      assert.equal(result.ok, false)
      assert.match(result.error, pattern)
    }
    reject({ targetDir: path.join(base, 'x'), isEnvOverride: true, envVarName: 'MOONBEAM_DATA_DIR' }, /MOONBEAM_DATA_DIR/)
    reject({ targetDir: 'relative/path' }, /绝对路径/)
    reject({ targetDir: currentDir }, /相同/)
    reject({ targetDir: path.join(currentDir, 'nested') }, /子目录或父目录/)
    reject({ targetDir: base }, /子目录或父目录/)
    const notDir = path.join(base, 'file.txt')
    fs.writeFileSync(notDir, 'x')
    reject({ targetDir: notDir }, /不是文件夹/)
    const busy = path.join(base, 'busy')
    fs.mkdirSync(busy)
    fs.writeFileSync(path.join(busy, 'random.txt'), 'user data')
    reject({ targetDir: busy }, /非空/)

    const empty = path.join(base, 'empty')
    fs.mkdirSync(empty)
    fs.writeFileSync(path.join(empty, '.DS_Store'), '')
    const emptyResult = inspectDataDirTarget({ currentDir, defaultDir, targetDir: empty })
    assert.equal(emptyResult.ok, true)
    assert.equal(emptyResult.isEmpty, true)
    assert.equal(emptyResult.hasExistingLibrary, false)
    assert.equal(emptyResult.targetDir, path.resolve(empty))
    assert.ok(emptyResult.estimatedBytes >= 64)

    fs.mkdirSync(defaultDir)
    fs.writeFileSync(path.join(defaultDir, 'data-dir.json'), '{}')
    const defaultResult = inspectDataDirTarget({ currentDir, defaultDir, targetDir: defaultDir })
    assert.equal(defaultResult.ok, true)
    assert.equal(defaultResult.isEmpty, true)

    const libraryTarget = path.join(base, 'library-target')
    fs.mkdirSync(libraryTarget)
    fs.writeFileSync(path.join(libraryTarget, 'library.db'), 'existing')
    const libraryResult = inspectDataDirTarget({ currentDir, defaultDir, targetDir: libraryTarget })
    assert.equal(libraryResult.ok, true)
    assert.equal(libraryResult.hasExistingLibrary, true)
    assert.equal(libraryResult.isEmpty, false)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('Data directory migration copies and verifies the full library, then repoints to the new folder (#81)', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const { migrateOrSwitchDataDir } = await importTypeScript('../src/main/dataDirMigration.ts')
  const { readConfiguredDataDirAt } = await importTypeScript('../src/main/dataDirConfig.ts')
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-datadir-migrate-'))
  let db = null
  try {
    const defaultDir = path.join(base, 'MoonBeam')
    const targetDir = path.join(base, 'external', 'MoonBeamData')
    db = seedMoonBeamDataDir(defaultDir, LibraryDatabase, 'source')
    const sourceDocIds = db.listDocuments().map((doc) => doc.id)
    const sourceNotes = db.listNotes('doc-source').map((note) => note.contentMd)
    const sourceCount = db.getDocumentCount()
    const settingsBefore = fs.readFileSync(path.join(defaultDir, 'settings.json'), 'utf8')
    let reopened = 0

    const result = await migrateOrSwitchDataDir({
      currentDir: defaultDir,
      defaultDir,
      targetDir,
      mode: 'migrate',
      cleanupOldData: false,
      closeDb: () => db.checkpointAndClose(),
      reopenDb: () => {
        reopened += 1
        db.reopen()
      },
      sourceDocCount: sourceCount
    })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.newDir, path.resolve(targetDir))
    assert.equal(result.migratedFiles, 6)
    assert.equal(reopened, 0)
    assert.equal(readConfiguredDataDirAt(defaultDir), path.resolve(targetDir))

    for (const rel of ['library.db', 'settings.json', 'files/paper.pdf', 'captures/cap.png', 'exports/notes.md', 'plugins/sample-plugin/manifest.json']) {
      assert.deepEqual(fs.readFileSync(path.join(targetDir, rel)), fs.readFileSync(path.join(defaultDir, rel)), `${rel} copied byte-for-byte`)
    }
    assert.equal(fs.readFileSync(path.join(targetDir, 'settings.json'), 'utf8'), settingsBefore)

    const migrated = new LibraryDatabase(path.join(targetDir, 'library.db'), targetDir)
    try {
      assert.deepEqual(migrated.listDocuments().map((doc) => doc.id), sourceDocIds)
      assert.deepEqual(migrated.listNotes('doc-source').map((note) => note.contentMd), sourceNotes)
      assert.equal(migrated.getDocumentCount(), sourceCount)
    } finally {
      migrated.close()
    }
    assert.ok(fs.existsSync(path.join(defaultDir, 'library.db')), 'old library is preserved when cleanup is off')
    assert.ok(fs.existsSync(path.join(defaultDir, 'files', 'paper.pdf')))
  } finally {
    db?.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('Migration cleanup removes only MoonBeam artifacts from the old folder and keeps the bootstrap pointer (#81)', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const { migrateOrSwitchDataDir } = await importTypeScript('../src/main/dataDirMigration.ts')
  const { readConfiguredDataDirAt } = await importTypeScript('../src/main/dataDirConfig.ts')
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-datadir-cleanup-'))
  let db = null
  try {
    const defaultDir = path.join(base, 'MoonBeam')
    const targetDir = path.join(base, 'external', 'MoonBeamData')
    db = seedMoonBeamDataDir(defaultDir, LibraryDatabase, 'source')
    fs.writeFileSync(path.join(defaultDir, 'user-notes.txt'), 'keep me')

    const result = await migrateOrSwitchDataDir({
      currentDir: defaultDir,
      defaultDir,
      targetDir,
      mode: 'migrate',
      cleanupOldData: true,
      closeDb: () => db.checkpointAndClose(),
      reopenDb: () => db.reopen(),
      sourceDocCount: db.getDocumentCount()
    })
    assert.equal(result.ok, true, result.error)
    for (const name of ['library.db', 'settings.json', 'files', 'captures', 'exports', 'plugins']) {
      assert.equal(fs.existsSync(path.join(defaultDir, name)), false, `${name} removed from old folder`)
    }
    assert.equal(fs.existsSync(path.join(defaultDir, 'data-dir.json')), true, 'bootstrap pointer is never deleted by cleanup')
    assert.equal(readConfiguredDataDirAt(defaultDir), path.resolve(targetDir))
    assert.equal(fs.readFileSync(path.join(defaultDir, 'user-notes.txt'), 'utf8'), 'keep me')
    assert.ok(fs.existsSync(path.join(targetDir, 'library.db')))
  } finally {
    db?.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('Switch repoints without overwriting an existing library, and migrate with backup keeps the target library (#81)', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const { migrateOrSwitchDataDir } = await importTypeScript('../src/main/dataDirMigration.ts')
  const { readConfiguredDataDirAt, writeConfiguredDataDirAt } = await importTypeScript('../src/main/dataDirConfig.ts')
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-datadir-switch-'))
  let source = null
  try {
    const defaultDir = path.join(base, 'MoonBeam')
    const targetDir = path.join(base, 'external', 'existing')
    source = seedMoonBeamDataDir(defaultDir, LibraryDatabase, 'source')
    const targetDb = seedMoonBeamDataDir(targetDir, LibraryDatabase, 'target')
    targetDb.checkpointAndClose()
    const targetLibraryBefore = fs.readFileSync(path.join(targetDir, 'library.db'))

    const switched = await migrateOrSwitchDataDir({
      currentDir: defaultDir,
      defaultDir,
      targetDir,
      mode: 'switch',
      closeDb: () => source.checkpointAndClose(),
      reopenDb: () => source.reopen()
    })
    assert.equal(switched.ok, true, switched.error)
    assert.equal(readConfiguredDataDirAt(defaultDir), path.resolve(targetDir))
    assert.deepEqual(fs.readFileSync(path.join(targetDir, 'library.db')), targetLibraryBefore)
    const switchedDb = new LibraryDatabase(path.join(targetDir, 'library.db'), targetDir)
    try {
      assert.deepEqual(switchedDb.listDocuments().map((doc) => doc.id), ['doc-target'])
    } finally {
      switchedDb.close()
    }

    writeConfiguredDataDirAt(null, defaultDir)
    source.reopen()
    const migrated = await migrateOrSwitchDataDir({
      currentDir: defaultDir,
      defaultDir,
      targetDir,
      mode: 'migrate',
      backupExisting: true,
      closeDb: () => source.checkpointAndClose(),
      reopenDb: () => source.reopen(),
      sourceDocCount: source.getDocumentCount()
    })
    assert.equal(migrated.ok, true, migrated.error)
    const backups = fs.readdirSync(targetDir).filter((name) => name.startsWith('backup-'))
    assert.equal(backups.length, 1)
    assert.deepEqual(fs.readFileSync(path.join(targetDir, backups[0], 'library.db')), targetLibraryBefore)
    const movedDb = new LibraryDatabase(path.join(targetDir, 'library.db'), targetDir)
    try {
      assert.deepEqual(movedDb.listDocuments().map((doc) => doc.id), ['doc-source'])
    } finally {
      movedDb.close()
    }
    assert.equal(readConfiguredDataDirAt(defaultDir), path.resolve(targetDir))
  } finally {
    source?.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('A failed migration rolls back copies, leaves the pointer unchanged, and reopens the original database (#81)', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const { migrateOrSwitchDataDir } = await importTypeScript('../src/main/dataDirMigration.ts')
  const { readConfiguredDataDirAt } = await importTypeScript('../src/main/dataDirConfig.ts')
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-datadir-rollback-'))
  const db = seedMoonBeamDataDir(path.join(base, 'MoonBeam'), LibraryDatabase, 'source')
  try {
    const defaultDir = path.join(base, 'MoonBeam')
    const targetDir = path.join(base, 'external', 'fresh')
    let reopened = 0

    const result = await migrateOrSwitchDataDir({
      currentDir: defaultDir,
      defaultDir,
      targetDir,
      mode: 'migrate',
      closeDb: () => db.checkpointAndClose(),
      reopenDb: () => {
        reopened += 1
        db.reopen()
      },
      sourceDocCount: db.getDocumentCount() + 3
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /文档数量校验不一致/)
    assert.equal(reopened, 1)
    assert.equal(readConfiguredDataDirAt(defaultDir), null)
    assert.equal(fs.existsSync(targetDir), false, 'rollback removes the target folder it created')
    assert.ok(fs.existsSync(path.join(defaultDir, 'files', 'paper.pdf')))
    assert.deepEqual(db.listDocuments().map((doc) => doc.id), ['doc-source'])
    db.close()
    db.close()
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('Data directory size estimate counts each MoonBeam file once, including settings.json (#81 review)', async () => {
  const { inspectDataDirTarget } = await importTypeScript('../src/main/dataDirMigration.ts')
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-datadir-estimate-'))
  try {
    const currentDir = path.join(base, 'current')
    fs.mkdirSync(path.join(currentDir, 'files'), { recursive: true })
    fs.writeFileSync(path.join(currentDir, 'library.db'), Buffer.alloc(100))
    fs.writeFileSync(path.join(currentDir, 'library.db-wal'), Buffer.alloc(20))
    fs.writeFileSync(path.join(currentDir, 'settings.json'), Buffer.alloc(50))
    fs.writeFileSync(path.join(currentDir, 'files', 'paper.pdf'), Buffer.alloc(30))
    const empty = path.join(base, 'empty')
    fs.mkdirSync(empty)
    const result = inspectDataDirTarget({ currentDir, defaultDir: path.join(base, 'default'), targetDir: empty })
    assert.equal(result.ok, true)
    assert.equal(result.estimatedBytes, 200)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

function shelfUserVersion(dbPath) {
  const raw = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return Number(raw.prepare('PRAGMA user_version').get().user_version)
  } finally {
    raw.close()
  }
}

test('Shelf groups schema is v2 on fresh libraries and upgrades a v1 library in place without losing data (#82)', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-shelf-migrate-'))
  const dbPath = path.join(root, 'library.db')
  try {
    let db = new LibraryDatabase(dbPath, root)
    try {
      db.insertDocument({ id: 'doc-v1', title: 'Legacy', format: 'pdf', filePath: 'files/legacy.pdf', fileHash: 'h1' })
      db.createNote({ docId: 'doc-v1', quoteText: 'q', contentMd: 'kept note' })
    } finally {
      db.checkpointAndClose()
    }
    assert.equal(shelfUserVersion(dbPath), 2)

    const raw = new DatabaseSync(dbPath)
    raw.exec('DROP TABLE shelf_group_items; DROP TABLE shelf_groups; PRAGMA user_version = 1;')
    raw.close()
    assert.equal(shelfUserVersion(dbPath), 1)

    db = new LibraryDatabase(dbPath, root)
    try {
      assert.equal(shelfUserVersion(dbPath), 2)
      assert.deepEqual(db.listShelfGroups(), [])
      assert.equal(db.getDocument('doc-v1').title, 'Legacy')
      assert.equal(db.listNotes('doc-v1')[0].contentMd, 'kept note')
      assert.equal(db.createShelfGroup('Migrated').name, 'Migrated')
    } finally {
      db.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Shelf group CRUD validates names, keeps order across reopen, and never touches documents or notes (#82)', async () => {
  const { LibraryDatabase, normalizeShelfGroupName } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-shelf-crud-'))
  const dbPath = path.join(root, 'library.db')
  let db = new LibraryDatabase(dbPath, root)
  try {
    assert.throws(() => normalizeShelfGroupName('   '), /分组名称不能为空/)
    assert.throws(() => normalizeShelfGroupName('a'.repeat(41)), /分组名称不能超过 40 个字符/)
    assert.equal(normalizeShelfGroupName(` ${'a'.repeat(40)} `), 'a'.repeat(40))

    db.insertDocument({ id: 'doc-a', title: 'Attention', format: 'pdf', filePath: 'files/a.pdf', fileHash: 'ha' })
    db.insertDocument({ id: 'doc-b', title: 'Bayes', format: 'md', filePath: 'files/b.md', fileHash: 'hb' })
    db.createNote({ docId: 'doc-a', quoteText: 'q', contentMd: 'note a' })

    const ml = db.createShelfGroup('Machine Learning')
    const cv = db.createShelfGroup('Vision')
    assert.throws(() => db.createShelfGroup('machine learning'), /已存在同名分组/)
    assert.throws(() => db.createShelfGroup('   '), /分组名称不能为空/)
    assert.deepEqual(db.listShelfGroups().map((group) => group.name), ['Machine Learning', 'Vision'])

    assert.equal(db.renameShelfGroup(cv.id, 'Computer Vision').name, 'Computer Vision')
    assert.throws(() => db.renameShelfGroup(cv.id, 'MACHINE LEARNING'), /已存在同名分组/)
    assert.throws(() => db.renameShelfGroup('missing', 'X'), /分组不存在/)

    let groups = db.setItemShelfGroups('doc-a', [ml.id, cv.id, 'unknown-group', ml.id], 'document')
    assert.deepEqual(groups.find((group) => group.id === ml.id).items, [{ id: 'doc-a', owner: 'document' }])
    assert.deepEqual(groups.find((group) => group.id === cv.id).items, [{ id: 'doc-a', owner: 'document' }])
    groups = db.setItemShelfGroups('doc-a', [cv.id], 'document')
    assert.deepEqual(groups.find((group) => group.id === ml.id).items, [])
    assert.throws(() => db.setItemShelfGroups('missing-doc', [ml.id]), /目标项目不存在/)

    db.setItemShelfGroups('doc-b', [ml.id], 'document')
    db.reorderShelfGroups([cv.id, ml.id])
    db.checkpointAndClose()
    db = new LibraryDatabase(dbPath, root)
    assert.deepEqual(db.listShelfGroups().map((group) => group.name), ['Computer Vision', 'Machine Learning'])
    assert.deepEqual(db.listShelfGroups().map((group) => group.sortOrder), [0, 1])

    db.deleteShelfGroup(cv.id)
    assert.deepEqual(db.listShelfGroups().map((group) => group.name), ['Machine Learning'])
    assert.equal(db.listDocuments().length, 2)
    assert.equal(db.listNotes('doc-a').length, 1)
    assert.equal(db.getDocument('doc-a').title, 'Attention')

    const raw = new DatabaseSync(dbPath)
    raw.prepare('INSERT INTO shelf_group_items (group_id, item_id, item_owner, added_at) VALUES (?, ?, ?, ?)').run(ml.id, 'ghost-doc', 'document', 1)
    raw.close()
    assert.equal(db.listShelfGroups()[0].items.some((member) => member.id === 'ghost-doc'), false, 'orphan memberships are never returned')

    db.deleteDocument('doc-b')
    assert.deepEqual(db.listShelfGroups()[0].items, [])
    const countRaw = new DatabaseSync(dbPath, { readOnly: true })
    try {
      assert.equal(countRaw.prepare("SELECT COUNT(*) AS c FROM shelf_group_items WHERE item_id = 'doc-b'").get().c, 0)
    } finally {
      countRaw.close()
    }
  } finally {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Shelf groups hold DocSite memberships and drop them when the site is deleted (#82)', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-shelf-site-'))
  const dbPath = path.join(root, 'library.db')
  const db = new LibraryDatabase(dbPath, root)
  try {
    const raw = new DatabaseSync(dbPath)
    raw.prepare('INSERT INTO doc_sites (id, title, profile_id, source_root) VALUES (?, ?, ?, ?)')
      .run('site-1', 'Sphinx Docs', 'sphinx', 'https://example.com/docs/')
    raw.close()
    const group = db.createShelfGroup('Docs')
    const groups = db.setItemShelfGroups('site-1', [group.id], 'site')
    assert.deepEqual(groups[0].items, [{ id: 'site-1', owner: 'site' }])
    assert.throws(() => db.setItemShelfGroups('no-such-site', [group.id], 'site'), /目标项目不存在/)

    db.deleteSiteRecords('site-1')
    assert.deepEqual(db.listShelfGroups()[0].items, [])
    const countRaw = new DatabaseSync(dbPath, { readOnly: true })
    try {
      assert.equal(countRaw.prepare("SELECT COUNT(*) AS c FROM shelf_group_items WHERE item_id = 'site-1'").get().c, 0)
    } finally {
      countRaw.close()
    }
  } finally {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Android shelf groups mirror the desktop schema and wire all six shelf-group bridge channels (#82)', () => {
  const kotlinDb = fs.readFileSync(path.resolve('android/app/src/main/java/com/moonbeam/reader/LibraryDatabase.kt'), 'utf8')
  const mainActivity = fs.readFileSync(path.resolve('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt'), 'utf8')
  const nativeBridgeSrc = fs.readFileSync(path.resolve('src/mobile/nativeBridge.ts'), 'utf8')
  const ipcSrc = fs.readFileSync(path.resolve('src/main/ipc.ts'), 'utf8')
  const preloadSrc = fs.readFileSync(path.resolve('src/preload/index.ts'), 'utf8')

  assert.ok(kotlinDb.includes('null, 6)'), 'Android SQLiteOpenHelper version is bumped to 6')
  const onCreateStart = kotlinDb.indexOf('override fun onCreate(')
  const onUpgradeStart = kotlinDb.indexOf('override fun onUpgrade(')
  const helperStart = kotlinDb.indexOf('private fun createShelfTables(')
  assert.ok(onCreateStart !== -1 && helperStart > onCreateStart && onUpgradeStart > helperStart, 'Android schema helper sits between onCreate and onUpgrade')
  assert.ok(kotlinDb.slice(onCreateStart, helperStart).includes('createShelfTables(db)'), 'onCreate creates shelf tables')
  const upgradeBody = kotlinDb.slice(onUpgradeStart, kotlinDb.indexOf('private fun isPathInsideDir'))
  assert.ok(upgradeBody.includes('if (oldVersion < 5)') && upgradeBody.includes('createShelfTables(db)'), 'onUpgrade creates shelf tables for v3 installs')
  const helperBody = kotlinDb.slice(helperStart, kotlinDb.indexOf('override fun onUpgrade('))
  for (const fragment of [
    'CREATE TABLE IF NOT EXISTS shelf_groups',
    'CREATE TABLE IF NOT EXISTS shelf_group_items',
    "CHECK (item_owner IN ('document', 'site'))",
    'PRIMARY KEY (group_id, item_id, item_owner)',
    'idx_shelf_groups_order',
    'idx_shelf_group_items_item'
  ]) {
    assert.ok(helperBody.includes(fragment), `Android shelf schema includes ${fragment}`)
  }
  const deleteBody = kotlinDb.slice(kotlinDb.indexOf('fun deleteDocument('), kotlinDb.indexOf('private fun removeUnreferencedCaptures'))
  assert.ok(deleteBody.includes('shelf_group_items'), 'Android deleteDocument removes shelf memberships')
  for (const method of ['listShelfGroups', 'createShelfGroup', 'renameShelfGroup', 'deleteShelfGroup', 'reorderShelfGroups', 'setItemShelfGroups']) {
    assert.ok(kotlinDb.includes(`fun ${method}(`), `Android LibraryDatabase exposes ${method}`)
  }

  const channels = ['shelf-group:list', 'shelf-group:create', 'shelf-group:rename', 'shelf-group:delete', 'shelf-group:reorder', 'shelf-group:set-item-groups']
  for (const channel of channels) {
    assert.ok(mainActivity.includes(`"${channel}" ->`), `MainActivity handles ${channel}`)
    assert.ok(nativeBridgeSrc.includes(`'${channel}'`), `nativeBridge invokes ${channel}`)
    assert.ok(ipcSrc.includes(`'${channel}'`), `desktop IPC handles ${channel}`)
    assert.ok(preloadSrc.includes(`'${channel}'`), `preload forwards ${channel}`)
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
  assert.ok(dbKt.includes('SQLiteOpenHelper(context, File(rootDir, "library.db").absolutePath, null, 6)') && dbKt.includes('tutor_replays'))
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
    assert.equal(winSpawned[0].cmd, 'cmd.exe')
    assert.ok(winSpawned[0].args.includes('start') && winSpawned[0].args.includes('powershell.exe'))
    assert.equal(winSpawned[0].opts.detached, true)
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

test('Plugin SDK v2 permissions, loopback long timeout, base64 fetch, vision/stream AI proxy, and cross-platform runtime APIs', async () => {
  const { ALL_PLUGIN_PERMISSIONS, validatePluginManifest } = await importTypeScript('../src/shared/plugins.ts')
  for (const perm of ['ai:vision', 'library:read', 'notes:write', 'reader:control']) {
    assert.ok(ALL_PLUGIN_PERMISSIONS.has(perm), `ALL_PLUGIN_PERMISSIONS must include ${perm}`)
  }
  const v2ManifestCheck = validatePluginManifest({
    id: 'sdk-v2-demo',
    name: 'SDK v2 Demo',
    version: '2.0.0',
    description: 'v2 test plugin',
    author: 'tester',
    permissions: ['network:fetch', 'ai:chat', 'ai:vision', 'library:read', 'notes:write', 'reader:control']
  })
  assert.equal(v2ManifestCheck.ok, true)

  const server = await createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub-sdk-v2',
      enforce: 'pre',
      resolveId(id) { return id === 'electron' ? '\0test-electron-sdk-v2' : null },
      load(id) {
        return id === '\0test-electron-sdk-v2'
          ? 'export const app = { getAppPath: () => process.cwd() }'
          : null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-sdk-v2-'))
  try {
    const { PluginManager, resolvePluginProxyTimeoutMs, isLoopbackHostname } = await server.ssrLoadModule('/src/main/pluginManager.ts')
    assert.equal(isLoopbackHostname('127.0.0.1'), true)
    assert.equal(isLoopbackHostname('localhost'), true)
    assert.equal(isLoopbackHostname('[::1]'), true)
    assert.equal(isLoopbackHostname('api.example.com'), false)
    assert.equal(resolvePluginProxyTimeoutMs(new URL('http://127.0.0.1:8765/anki'), 90_000), 90_000)
    assert.equal(resolvePluginProxyTimeoutMs(new URL('http://localhost:8000/ocr'), 999_000), 120_000)
    assert.equal(resolvePluginProxyTimeoutMs(new URL('https://api.example.com/v1'), 90_000), 30_000)
    assert.equal(resolvePluginProxyTimeoutMs(new URL('https://api.example.com/v1')), 15_000)

    // Install two local plugins on disk: one with ai:chat only, one with full v2 permissions
    const installStub = (id, perms) => {
      const dir = path.join(tmpDir, id)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        id,
        name: id,
        version: '1.0.0',
        description: 'test',
        author: 'tester',
        permissions: perms
      }))
      fs.writeFileSync(path.join(dir, 'main.js'), 'module.exports = { onload() {} }')
    }
    installStub('chat-only', ['network:fetch', 'ai:chat'])
    installStub('full-v2', ['network:fetch', 'ai:chat', 'ai:vision', 'library:read', 'notes:write', 'reader:control'])

    const llmCalls = []
    const abortedIds = []
    const fakeLlm = {
      async streamChat(req, onEvent) {
        llmCalls.push(req)
        onEvent({ requestId: req.requestId, type: 'delta', delta: 'Hello ' })
        onEvent({ requestId: req.requestId, type: 'delta', delta: 'SDKv2' })
        onEvent({ requestId: req.requestId, type: 'done', fullText: 'Hello SDKv2' })
      },
      abort(requestId) {
        abortedIds.push(requestId)
      }
    }
    const fakeSettings = { getPublicSettings: () => ({ pluginSafeMode: false, pluginRegistryUrl: '' }) }
    const pm = new PluginManager(tmpDir, fakeSettings, fakeLlm)

    // Base64 binary fetch + headers
    const binPayload = Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
    const fetchRes = await pm.proxyFetch(
      'full-v2',
      'http://127.0.0.1:8000/img.png',
      { responseType: 'base64', timeoutMs: 60_000 },
      async () => new Response(binPayload, { status: 200, headers: { 'Content-Type': 'image/png', 'X-Worker': 'py' } })
    )
    assert.equal(fetchRes.ok, true)
    assert.equal(fetchRes.bodyBase64, Buffer.from(binPayload).toString('base64'))
    assert.equal(fetchRes.contentType, 'image/png')
    assert.equal(fetchRes.headers['x-worker'], 'py')

    // Vision permission guard: chat-only plugin cannot pass imageDataUrl
    const tinyPng = 'data:image/png;base64,iVBORw0KGgo='
    const deniedVision = await pm.proxyAiComplete('chat-only', 'describe', { imageDataUrl: tinyPng })
    assert.equal(deniedVision.ok, false)
    assert.match(deniedVision.error, /ai:vision/)

    // full-v2 plugin passes imageDataUrl -> routed with imageBase64 and useFastModel=false
    const okVision = await pm.proxyAiComplete('full-v2', 'describe', { imageDataUrl: tinyPng, temperature: 0.2, maxTokens: 512 })
    assert.equal(okVision.ok, true)
    assert.equal(okVision.text, 'Hello SDKv2')
    assert.equal(llmCalls.at(-1).imageBase64, tinyPng)
    assert.equal(llmCalls.at(-1).useFastModel, false)
    assert.equal(llmCalls.at(-1).temperature, 0.2)
    assert.equal(llmCalls.at(-1).maxTokens, 512)

    // Streaming AI proxy emits delta & done
    const streamEvs = []
    const started = pm.proxyAiStreamStart('full-v2', 'req-v2-1', 'stream me', { useFastModel: true }, (ev) => streamEvs.push(ev))
    assert.equal(started.ok, true)
    await new Promise((r) => setTimeout(r, 15))
    assert.deepEqual(streamEvs.map((e) => e.type), ['delta', 'delta', 'done'])
    assert.equal(streamEvs[2].fullText, 'Hello SDKv2')

    // Runtime Manager end-to-end test: library, notes CRUD, reader control, events + unload cleanup, ai.stream
    const { PluginRuntimeManager, PLUGIN_SDK_VERSION } = await server.ssrLoadModule('/src/renderer/src/engine/pluginRuntime.ts')
    assert.equal(PLUGIN_SDK_VERSION, '2.0')

    const prevWindow = globalThis.window
    const runtimeEvents = []
    const streamListeners = new Set()
    const createdNotes = []
    let jumpedPage = 0
    let jumpedNote = ''
    let scrolledQuery = ''
    let openedDocId = ''
    let notesMutatedDocId = ''

    const sampleDoc = { id: 'doc-1', title: 'Attention Paper', format: 'pdf', totalPages: 12, lastPdfPage: 3 }
    const sampleNote = { id: 'note-1', docId: 'doc-1', contentMd: 'init', quoteText: 'q', highlightColor: 'amber', markStyle: 'highlight', anchor: { type: 'pdf', pageNumber: 3 } }

    globalThis.window = {
      api: {
        platform: 'linux',
        listPlugins: async () => [
          {
            manifest: {
              id: 'v2-runtime-test',
              name: 'V2 Runtime Test',
              version: '1.0.0',
              description: 'test',
              author: 'tester',
              permissions: ['ai:chat', 'ai:vision', 'library:read', 'notes:write', 'reader:control', 'ui:commands']
            },
            enabled: true
          },
          {
            manifest: {
              id: 'readonly-plugin',
              name: 'Readonly Plugin',
              version: '1.0.0',
              description: 'test',
              author: 'tester',
              permissions: ['library:read', 'ui:commands']
            },
            enabled: true
          }
        ],
        readPluginBundle: async (id) => {
          if (id === 'v2-runtime-test') {
            return {
              mainCode: `
                module.exports = {
                  onload(ctx) {
                    globalThis.__SDK_V2_META__ = { sdkVersion: ctx.sdkVersion, platform: ctx.platform };
                    ctx.events.on('document:open', (p) => globalThis.__SDK_V2_EVENTS__.push('open:' + p.doc.id));
                    ctx.events.on('note:create', (p) => globalThis.__SDK_V2_EVENTS__.push('note:' + p.note.id));
                    ctx.registerCommand({
                      id: 'exercise',
                      title: 'Exercise v2',
                      async run() {
                        const docs = await ctx.library.listDocuments();
                        const text = await ctx.library.getDocumentText('doc-1');
                        const hits = await ctx.library.searchChunks('doc-1', 'attention', 5);
                        const created = await ctx.notes.create({ contentMd: 'from plugin', quoteText: 'q' });
                        const updated = await ctx.notes.update(created.id, { contentMd: 'updated' });
                        await ctx.notes.delete(updated.id);
                        const st = ctx.reader.getState();
                        await ctx.reader.openDocument('doc-1');
                        ctx.reader.jumpToPage(7);
                        ctx.reader.jumpToNote('note-1');
                        ctx.reader.scrollToText('softmax');
                        const chunks = [];
                        const handle = ctx.ai.stream('hi', { useFastModel: true }, { onDelta: (d) => chunks.push(d) });
                        const finalRes = await handle.promise;
                        globalThis.__SDK_V2_RUN__ = { docsCount: docs.length, text, hitsCount: hits.length, statePage: st.currentPage, chunks, finalText: finalRes.text };
                      }
                    });
                  }
                };
              `
            }
          }
          return {
            mainCode: `
              module.exports = {
                onload(ctx) {
                  ctx.registerCommand({
                    id: 'denied',
                    title: 'Should Deny Write',
                    async run() {
                      await ctx.notes.create({ contentMd: 'forbidden' });
                    }
                  });
                }
              };
            `
          }
        },
        listDocuments: async () => [sampleDoc],
        getDocChunks: async () => [{ id: 'c1', docId: 'doc-1', chunkIndex: 0, pageNumber: 1, headingPath: null, content: 'Attention is all you need' }],
        searchDocChunks: async () => [{ id: 'c1', docId: 'doc-1', chunkIndex: 0, pageNumber: 1, headingPath: null, content: 'Attention is all you need' }],
        listNotes: async () => [sampleNote],
        createNote: async (input) => {
          const rec = { id: 'note-new', ...input }
          createdNotes.push(rec)
          return rec
        },
        updateNote: async (input) => ({ ...sampleNote, id: input.id, contentMd: input.contentMd }),
        deleteNote: async () => undefined,
        startPluginAiStream: async (_pid, requestId) => {
          setTimeout(() => {
            for (const fn of streamListeners) fn({ requestId, type: 'delta', delta: 'Tok1' })
            for (const fn of streamListeners) fn({ requestId, type: 'done', fullText: 'Tok1' })
          }, 5)
          return { ok: true }
        },
        abortPluginAiStream: async () => undefined,
        onPluginAiStreamEvent: (cb) => {
          streamListeners.add(cb)
          return () => streamListeners.delete(cb)
        }
      }
    }
    globalThis.__SDK_V2_EVENTS__ = runtimeEvents

    try {
      const runtime = new PluginRuntimeManager()
      runtime.setHostBridge({
        getActiveDoc: () => sampleDoc,
        getNotes: () => [sampleNote],
        getReaderState: () => ({ docId: 'doc-1', title: 'Attention Paper', format: 'pdf', currentPage: 5, totalPages: 12 }),
        openDocument: async (id) => { openedDocId = id; return true },
        jumpToPage: (p) => { jumpedPage = p },
        jumpToNote: (id) => { jumpedNote = id; return true },
        scrollToText: (q) => { scrolledQuery = q; return true },
        onNotesMutated: (id) => { notesMutatedDocId = id }
      })
      const snap = await runtime.reload({ safeMode: false, showToast: () => undefined })
      assert.deepEqual(snap.errors, {})
      assert.deepEqual(globalThis.__SDK_V2_META__, { sdkVersion: '2.0', platform: 'linux' })

      runtime.emitEvent('document:open', { doc: sampleDoc })
      assert.deepEqual(runtimeEvents, ['open:doc-1'])

      const exerciseCmd = snap.commands.find((c) => c.id === 'v2-runtime-test:exercise')
      assert.ok(exerciseCmd)
      await exerciseCmd.run({ getActiveDoc: () => sampleDoc, getNotes: () => [sampleNote], showToast: () => undefined })
      assert.deepEqual(globalThis.__SDK_V2_RUN__, {
        docsCount: 1,
        text: 'Attention is all you need',
        hitsCount: 1,
        statePage: 5,
        chunks: ['Tok1'],
        finalText: 'Tok1'
      })
      assert.equal(openedDocId, 'doc-1')
      assert.equal(jumpedPage, 7)
      assert.equal(jumpedNote, 'note-1')
      assert.equal(scrolledQuery, 'softmax')
      assert.equal(notesMutatedDocId, 'doc-1')
      assert.ok(runtimeEvents.includes('note:note-new'))

      // Permission isolation: readonly-plugin cannot call notes.create
      const deniedCmd = snap.commands.find((c) => c.id === 'readonly-plugin:denied')
      await assert.rejects(() => deniedCmd.run({ getActiveDoc: () => sampleDoc, getNotes: () => [], showToast: () => undefined }), /notes:write/)

      // unloadAll automatically removes all plugin event listeners
      runtime.unloadAll()
      const countBefore = runtimeEvents.length
      runtime.emitEvent('document:open', { doc: sampleDoc })
      assert.equal(runtimeEvents.length, countBefore, 'unloaded plugin must no longer receive host events')
    } finally {
      globalThis.window = prevWindow
      delete globalThis.__SDK_V2_EVENTS__
      delete globalThis.__SDK_V2_META__
      delete globalThis.__SDK_V2_RUN__
    }

    // Verify Android native parity wiring
    const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
    const pluginStoreKt = read('android/app/src/main/java/com/moonbeam/reader/PluginStore.kt')
    assert.ok(pluginStoreKt.includes('"ai:vision"') && pluginStoreKt.includes('"library:read"') && pluginStoreKt.includes('"notes:write"') && pluginStoreKt.includes('"reader:control"'))
    assert.ok(pluginStoreKt.includes('MAX_LOCAL_PROXY_TIMEOUT_MS = 120_000') && pluginStoreKt.includes('fun proxyAiStreamStart('))
    const mainActKt = read('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt')
    assert.ok(mainActKt.includes('"plugin:ai-stream-start"') && mainActKt.includes('"plugin:ai-stream-abort"') && mainActKt.includes('"plugin:ai-stream-event"'))
    const bridgeTs = read('src/mobile/nativeBridge.ts')
    assert.ok(bridgeTs.includes("'plugin:ai-stream-event'") && bridgeTs.includes('startPluginAiStream'))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    await server.close()
  }
})

test('Plugin dialog close button resists topbar drag hit-testing and plugin settings buttons stay persistent (#74, #75)', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const globalCss = read('src/renderer/src/styles/global.css')
  assert.ok(globalCss.includes('body:has(.modal-backdrop) .topbar'), 'modals disable topbar drag region')
  assert.ok(globalCss.includes('body:has(dialog[open]) .topbar'), 'open dialogs disable topbar drag region')
  assert.ok(globalCss.includes('.plugin-dialog') && globalCss.includes('-webkit-app-region: no-drag'))
  const headerStart = globalCss.indexOf('.plugin-dialog-header {')
  const headerBlock = globalCss.slice(headerStart, globalCss.indexOf('}', headerStart) + 1)
  assert.ok(headerBlock.includes('position: sticky') && headerBlock.includes('top: 0'),
    '.plugin-dialog-header stays sticky inside scrollable plugin dialogs')

  const settingsModal = read('src/renderer/src/components/SettingsModal.tsx')
  assert.ok(settingsModal.includes('window.api.setPluginEnabled(pluginId, nextEnabled)') &&
    settingsModal.includes('await onPluginsChanged?.()'),
    'toggling a plugin applies immediately and reloads plugin runtime without requiring save & reopen')
  assert.ok(!settingsModal.includes('{hasSettings &&'),
    'desktop plugin card always renders the settings button regardless of enabled state')
  assert.ok(settingsModal.includes('disabled={!canOpenSettings}'),
    'desktop plugin settings button stays visible as disabled when unavailable')
  assert.ok(settingsModal.includes('pluginEnabledDraft') && settingsModal.includes('hasPluginToggleChanges'),
    'preserves draft tracking compatibility')

  const mobileSheet = read('src/mobile/components/MobilePluginsSheet.tsx')
  assert.ok(!mobileSheet.includes('{pluginSettingsPanels.some((panel) => panel.pluginId === rec.manifest.id) &&'),
    'mobile plugin card always renders the settings button regardless of enabled state')
  assert.ok(mobileSheet.includes('disabled={!canOpenSettings}'))

  const mobileCss = read('src/mobile/styles/mobile.css')
  assert.ok(mobileCss.includes('.m-icon-btn:disabled'), 'mobile icon button styles disabled state')
})

test('Android IME inset resizing (#76), native selection handle dismissal (#77), and PDF/Flow paged navigation (#78)', async () => {
  const {
    computeFlowPageMetrics,
    computeSnappedNextScrollTop,
    computePrevPageScrollTop,
    classifyHorizontalSwipe,
    classifyTapZone
  } = await importTypeScript('../src/renderer/src/engine/flowPager.ts')

  // 1. Flow page metrics & boundaries (#78)
  const shortDoc = computeFlowPageMetrics(0, 600, 700)
  assert.equal(shortDoc.currentPage, 1)
  assert.equal(shortDoc.totalPages, 1)
  assert.equal(shortDoc.readingPercent, 100)

  const longTop = computeFlowPageMetrics(0, 2400, 600)
  assert.equal(longTop.currentPage, 1)
  assert.ok(longTop.totalPages >= 4)
  assert.equal(longTop.readingPercent, 0)

  const longEnd = computeFlowPageMetrics(1800, 2400, 600)
  assert.equal(longEnd.currentPage, longEnd.totalPages)
  assert.equal(longEnd.readingPercent, 100)

  // 2. Line-boundary snapping avoids half-cut text lines (#78)
  const nextSnapped = computeSnappedNextScrollTop({
    currentScrollTop: 0,
    maxScrollTop: 1800,
    clientHeight: 600,
    lineTops: [100, 320, 566, 610, 800],
    topChromeOffset: 60,
    bottomSafeOffset: 80
  })
  // viewportBottom = 600 - 80 = 520; window [464, 530] has no match; test a line straddling ~510
  const nextAtBoundary = computeSnappedNextScrollTop({
    currentScrollTop: 0,
    maxScrollTop: 1800,
    clientHeight: 600,
    lineTops: [120, 340, 506, 540, 800],
    topChromeOffset: 60,
    bottomSafeOffset: 80
  })
  assert.equal(nextAtBoundary, 506 - 60)
  assert.equal(
    computeSnappedNextScrollTop({
      currentScrollTop: 1800,
      maxScrollTop: 1800,
      clientHeight: 600,
      lineTops: [1900]
    }),
    null
  )
  assert.equal(
    computePrevPageScrollTop({ currentScrollTop: 0, clientHeight: 600, lineTops: [0, 300] }),
    null
  )
  const prevSnapped = computePrevPageScrollTop({
    currentScrollTop: 900,
    clientHeight: 600,
    lineTops: [120, 380, 620],
    topChromeOffset: 60
  })
  assert.ok(prevSnapped !== null && prevSnapped < 900 && prevSnapped > 0)

  // 3. Swipe & 3-zone tap classifiers (#78)
  assert.equal(classifyHorizontalSwipe({ dx: -90, dy: 10, durationMs: 220 }), 'next')
  assert.equal(classifyHorizontalSwipe({ dx: 85, dy: -12, durationMs: 220 }), 'prev')
  assert.equal(classifyHorizontalSwipe({ dx: -18, dy: 4, durationMs: 200 }), null)
  assert.equal(classifyHorizontalSwipe({ dx: -70, dy: 90, durationMs: 200 }), null)
  assert.equal(classifyTapZone(50, 0, 400), 'prev')
  assert.equal(classifyTapZone(200, 0, 400), 'center')
  assert.equal(classifyTapZone(360, 0, 400), 'next')

  // 4. Native Android #76 + #77 + #78 SettingsStore & WebView contracts
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const mainAct = read('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt')
  assert.ok(mainAct.includes('private lateinit var rootContainer: FrameLayout'))
  assert.ok(mainAct.includes('ViewCompat.setOnApplyWindowInsetsListener(rootContainer)'))
  assert.ok(mainAct.includes('WindowInsetsCompat.CONSUMED'))
  assert.ok(mainAct.includes('override fun onActionModeStarted(mode: ActionMode?)'))
  assert.ok(mainAct.includes('fun clearWebSelection()') && mainAct.includes('activeActionMode?.finish()'))

  const settingsStoreKt = read('android/app/src/main/java/com/moonbeam/reader/SettingsStore.kt')
  assert.ok(settingsStoreKt.includes('"flowLayoutMode"'))

  const bridgeTs = read('src/mobile/nativeBridge.ts')
  assert.ok(bridgeTs.includes('--android-ime-bottom') && bridgeTs.includes("classList.toggle('ime-open'"))
  assert.ok(bridgeTs.includes('export function dismissNativeTextSelection') && bridgeTs.includes('clearWebSelection?.()'))
  assert.ok(bridgeTs.includes("flowLayoutMode: 'scroll'"))

  const mobileCss = read('src/mobile/styles/mobile.css')
  assert.ok(!mobileCss.includes('86vh') && !mobileCss.includes('82vh'), 'mobile sheets avoid fixed vh under IME')
  assert.ok(mobileCss.includes('html.ime-open .m-sheet-panel') && mobileCss.includes('.m-turn-next'))
  assert.ok(!mobileCss.includes('.m-pdf-pager') && !mobileCss.includes('.m-flow-pager'), 'mobile omits floating bottom pager bar')

  const mobileSelBar = read('src/mobile/components/MobileSelectionBar.tsx')
  assert.ok(mobileSelBar.includes('dismissNativeTextSelection()'))

  const mobileFlow = read('src/mobile/components/MobileFlowReader.tsx')
  assert.ok(mobileFlow.includes('classifyHorizontalSwipe') && mobileFlow.includes('classifyTapZone'))
  assert.ok(!mobileFlow.includes('m-flow-pager') && !mobileFlow.includes('layoutMode'))

  const mobilePdf = read('src/mobile/components/MobilePdfReader.tsx')
  assert.ok(mobilePdf.includes('classifyHorizontalSwipe') && mobilePdf.includes('classifyTapZone'))
  assert.ok(!mobilePdf.includes('m-pdf-pager'))

  const mobileReader = read('src/mobile/components/MobileReader.tsx')
  assert.ok(mobileReader.includes('settings.pdfLayoutMode') && !mobileReader.includes('settings.flowLayoutMode'))
  assert.ok(mobileReader.includes('dismissNativeTextSelection()'))

  const desktopFlow = read('src/renderer/src/components/FlowReader.tsx')
  assert.ok(desktopFlow.includes("ArrowRight") && desktopFlow.includes('flow-pager-bar'))

  const appearance = read('src/renderer/src/components/AppearanceControls.tsx')
  assert.ok(appearance.includes('flowLayoutMode') && appearance.includes("'翻页'"))
})

test('Shelf group covers persist as PNG, reset cleanly, cascade on group delete, and reject unknown groups (#82)', async () => {
  const { LibraryDatabase } = await importTypeScript('../src/main/db.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-shelf-cover-'))
  const dbPath = path.join(root, 'library.db')
  const db = new LibraryDatabase(dbPath, root)
  try {
    db.insertDocument({ id: 'doc-cover', title: 'Cover doc', format: 'pdf', filePath: 'files/c.pdf', fileHash: 'hc' })
    const group = db.createShelfGroup('Covered')
    db.setItemShelfGroups('doc-cover', [group.id], 'document')
    assert.equal(group.coverId, null)

    const png = Uint8Array.of(137, 80, 78, 71, 1, 2, 3)
    const coverId = db.setShelfGroupCover(group.id, png)
    assert.equal(db.listShelfGroups()[0].coverId, coverId)
    assert.deepEqual(Buffer.from(db.readShelfGroupCover(group.id, coverId)), Buffer.from(png))
    assert.equal(db.readShelfGroupCover(group.id, 'wrong-cover-id'), null)

    const replacedId = db.setShelfGroupCover(group.id, Uint8Array.of(9, 9))
    assert.notEqual(replacedId, coverId)
    assert.equal(db.listShelfGroups()[0].coverId, replacedId)
    assert.equal(db.readShelfGroupCover(group.id, coverId), null, 'replaced cover is no longer readable')

    db.resetShelfGroupCover(group.id)
    assert.equal(db.listShelfGroups()[0].coverId, null)
    assert.equal(db.readShelfGroupCover(group.id, replacedId), null)

    db.setShelfGroupCover(group.id, png)
    db.deleteShelfGroup(group.id)
    const raw = new DatabaseSync(dbPath, { readOnly: true })
    try {
      assert.equal(raw.prepare('SELECT COUNT(*) AS c FROM shelf_group_covers').get().c, 0, 'cover row cascades with its group')
    } finally {
      raw.close()
    }
    assert.equal(db.getDocument('doc-cover').title, 'Cover doc')
    assert.equal(db.listDocuments().length, 1)
    assert.throws(() => db.setShelfGroupCover('missing-group', png), /分组不存在/)
  } finally {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Android and bridge wiring covers shelf group covers: schema v5, cover channels, and picker routing (#82)', () => {
  const kotlinDb = fs.readFileSync(path.resolve('android/app/src/main/java/com/moonbeam/reader/LibraryDatabase.kt'), 'utf8')
  const mainActivity = fs.readFileSync(path.resolve('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt'), 'utf8')
  const nativeBridgeSrc = fs.readFileSync(path.resolve('src/mobile/nativeBridge.ts'), 'utf8')
  const ipcSrc = fs.readFileSync(path.resolve('src/main/ipc.ts'), 'utf8')
  const preloadSrc = fs.readFileSync(path.resolve('src/preload/index.ts'), 'utf8')

  assert.ok(kotlinDb.includes('null, 6)'), 'Android SQLiteOpenHelper version is 6')
  assert.ok(kotlinDb.includes('if (oldVersion < 5)'), 'onUpgrade creates cover table for older installs')
  assert.ok(kotlinDb.includes('CREATE TABLE IF NOT EXISTS shelf_group_covers'), 'Android cover table DDL')
  assert.ok(kotlinDb.includes('LEFT JOIN shelf_group_covers') && kotlinDb.includes('"coverId"'), 'listShelfGroups returns coverId')
  for (const method of ['readShelfGroupCover', 'setShelfGroupCover', 'resetShelfGroupCover']) {
    assert.ok(kotlinDb.includes(`fun ${method}(`), `Android LibraryDatabase exposes ${method}`)
  }
  assert.ok(mainActivity.includes('Triple<String, String, String>'), 'pending cover call tracks its target kind')
  assert.ok(mainActivity.includes('"group" -> db.setShelfGroupCover(') && mainActivity.includes('"site" -> db.setSiteCover('), 'picker stores group and site covers')
  assert.ok(mainActivity.includes('"shelf-group:choose-cover"') && mainActivity.includes('Triple(callId, groupId, "group")'), 'choose-cover routes to the group picker')
  for (const channel of ['shelf-group:read-cover', 'shelf-group:choose-cover', 'shelf-group:reset-cover']) {
    assert.ok(nativeBridgeSrc.includes(`'${channel}'`), `nativeBridge invokes ${channel}`)
    assert.ok(ipcSrc.includes(`'${channel}'`), `desktop IPC handles ${channel}`)
    assert.ok(preloadSrc.includes(`'${channel}'`), `preload forwards ${channel}`)
  }
  assert.ok(mainActivity.includes('"shelf-group:read-cover" ->') && mainActivity.includes('"shelf-group:reset-cover" ->'), 'MainActivity handles read and reset cover')
})

test('Bookshelf sidebar keeps only the library views and no shelf group markup (#82 refinement)', () => {
  const bookshelfSrc = fs.readFileSync(path.resolve('src/renderer/src/components/Bookshelf.tsx'), 'utf8')
  const sidebar = bookshelfSrc.slice(bookshelfSrc.indexOf('<aside className="shelf-sidebar"'), bookshelfSrc.indexOf('</aside>'))
  assert.ok(sidebar.includes('shelf-nav'), 'sidebar still renders the library views')
  assert.equal(sidebar.includes('shelf-groups-nav'), false, 'sidebar has no group section')
  assert.equal(bookshelfSrc.includes('shelf-groups-nav'), false, 'group section markup is gone everywhere in Bookshelf')
  const css = fs.readFileSync(path.resolve('src/renderer/src/styles/bookshelf.css'), 'utf8')
  assert.equal(css.includes('.shelf-groups-nav'), false, 'sidebar group styles are removed')
})

test('Shelf folders: root hides grouped items, folder views, drag move and move-out, search, and format filters (#82 unified grid)', async () => {
  const { buildGroupMembership, filterShelfFoldersAndItems, computeAddItemToGroup, computeRemoveItemFromGroup, getItemGroupIds } =
    await importTypeScript('../src/renderer/src/engine/shelfFolders.ts')
  const items = [
    { id: 'a', title: 'Attention Is All You Need', format: 'pdf', owner: 'document' },
    { id: 'b', title: 'Bayes Notes', format: 'md', owner: 'document' },
    { id: 'c', title: 'Calculus Handbook', format: 'epub', owner: 'document' },
    { id: 's1', title: 'Sphinx Docs', format: 'html', owner: 'site' }
  ]
  const makeGroup = (id, name, members) => ({
    id, name, sortOrder: 0, createdAt: 0, updatedAt: 0, coverId: null,
    items: members.map(([memberId, owner]) => ({ id: memberId, owner }))
  })
  const groups = [makeGroup('g-ml', 'Machine Learning', [['a', 'document']]), makeGroup('g-empty', 'Empty Folder', [])]
  const membership = buildGroupMembership(groups)
  const view = (overrides, current = { groups, membership }) => filterShelfFoldersAndItems({
    items, groups: current.groups, membership: current.membership, inAllView: true, activeGroupId: null, format: 'all', query: '', ...overrides
  })

  const root = view({})
  assert.deepEqual(root.visibleFolders.map((group) => group.id), ['g-ml', 'g-empty'], 'root shows every folder, including empty ones')
  assert.deepEqual(root.visibleItems.map((item) => item.id), ['b', 'c', 's1'], 'root hides grouped items')

  const folder = view({ activeGroupId: 'g-ml' })
  assert.deepEqual(folder.visibleFolders, [])
  assert.deepEqual(folder.visibleItems.map((item) => item.id), ['a'], 'opening a folder shows only its members')

  const moved = computeAddItemToGroup(getItemGroupIds(membership, 'b', 'document'), 'g-ml')
  assert.equal(moved.changed, true)
  const groupsAfterDrop = [makeGroup('g-ml', 'Machine Learning', [['a', 'document'], ['b', 'document']]), makeGroup('g-empty', 'Empty Folder', [])]
  const membershipAfterDrop = buildGroupMembership(groupsAfterDrop)
  const afterDrop = { groups: groupsAfterDrop, membership: membershipAfterDrop }
  assert.deepEqual(view({}, afterDrop).visibleItems.map((item) => item.id), ['c', 's1'], 'moved item leaves the root')
  assert.deepEqual(view({ activeGroupId: 'g-ml' }, afterDrop).visibleItems.map((item) => item.id), ['a', 'b'], 'moved item appears in its folder')
  assert.equal(computeAddItemToGroup(getItemGroupIds(membershipAfterDrop, 'b', 'document'), 'g-ml').changed, false, 'dropping on the same folder is a no-op')

  const removed = computeRemoveItemFromGroup(['g-ml'], 'g-ml')
  assert.deepEqual(removed, { nextGroupIds: [], changed: true })
  assert.equal(computeRemoveItemFromGroup(['g-ml'], 'other').changed, false)
  const restored = view({}, { groups: [makeGroup('g-ml', 'Machine Learning', [])], membership: buildGroupMembership([makeGroup('g-ml', 'Machine Learning', [])]) })
  assert.ok(restored.visibleItems.some((item) => item.id === 'a'), 'moving an item out restores it to the root')

  assert.deepEqual(view({ query: 'machine' }).visibleFolders.map((group) => group.id), ['g-ml'], 'search matches folder names at root')
  const searchItems = view({ query: 'attention' })
  assert.deepEqual(searchItems.visibleItems.map((item) => item.id), ['a'], 'search finds grouped items at root')
  assert.deepEqual(searchItems.visibleFolders, [])

  assert.deepEqual(view({ format: 'epub' }).visibleFolders, [], 'format filter hides folders without matching members')
  assert.deepEqual(view({ format: 'epub' }).visibleItems.map((item) => item.id), ['c'])
  assert.deepEqual(view({ format: 'pdf' }).visibleFolders.map((group) => group.id), ['g-ml'], 'format filter keeps folders with matching members')
  assert.deepEqual(view({ format: 'pdf' }).visibleItems, [], 'grouped pdf stays inside its folder at root')

  const recent = filterShelfFoldersAndItems({ items, groups, membership, inAllView: false, activeGroupId: null, format: 'all', query: '' })
  assert.deepEqual(recent.visibleFolders, [], 'non-all views hide folder cards')
  assert.deepEqual(recent.visibleItems.map((item) => item.id), ['a', 'b', 'c', 's1'], 'non-all views still show grouped items')
})

test('Bookshelf structure: unified grid, toolbar group manager, visual add-link popover, and pointer drag wiring (#82 refinement)', () => {
  const controls = fs.readFileSync(path.resolve('src/renderer/src/components/BookshelfControls.tsx'), 'utf8')
  assert.ok(controls.includes('FolderPlus') && controls.includes('新建或管理分组'), 'group manager lives in the toolbar')
  assert.ok(controls.includes('shelf-add-caps') && controls.includes('shelf-add-header'), 'DocSite link popover uses visual capability badges')
  assert.equal(controls.includes('原生支持 Sphinx，其余文档站可通过插件扩展'), false, 'verbose link sentence is removed')

  const bookshelf = fs.readFileSync(path.resolve('src/renderer/src/components/Bookshelf.tsx'), 'utf8')
  assert.equal(bookshelf.includes('shelf-folder-grid'), false, 'separate folder grid is gone')
  assert.ok(bookshelf.includes('className="book-grid"') && bookshelf.includes('<GroupFolderCard'), 'folders render inside the book grid')
  assert.ok(bookshelf.includes('data-drop-folder-id={group.id}') && bookshelf.includes('data-drop-root="true"'), 'drop targets are marked')
  assert.ok(bookshelf.includes('useShelfPointerDrag') && bookshelf.includes('draggable={false}'), 'pointer drag is wired without native image drag')

  const mobile = fs.readFileSync(path.resolve('src/mobile/components/MobileBookshelf.tsx'), 'utf8')
  assert.ok(mobile.includes('className="m-shelf-grid"') && mobile.includes('MobileFolderCard'), 'mobile folders render inside the book grid')
  assert.equal(mobile.includes('m-folder-strip'), false, 'mobile folder strip is removed')
  assert.ok(mobile.includes('useShelfPointerDrag') && mobile.includes('data-drop-root="true"'), 'mobile drag and drop targets are wired')
})

test('Android long-press drag suppresses native text selection and callouts, and drives touch drags via touch events (#82 touch fix)', () => {
  const mobileCss = fs.readFileSync(path.resolve('src/mobile/styles/mobile.css'), 'utf8')
  assert.match(mobileCss, /\.m-book-card[^{]*\{[^}]*-webkit-touch-callout: none/, 'book cards suppress touch callouts')
  assert.match(mobileCss, /\.m-book-card[^{]*\{[^}]*-webkit-user-select: none/, 'book cards suppress webkit text selection')
  assert.match(mobileCss, /\.m-book-card[^{]*\{[^}]*user-select: none/, 'book cards suppress text selection')
  assert.match(mobileCss, /\.m-shelf-root\.is-dragging-item[^{]*\{[^}]*touch-action: none/, 'dragging shelf disables panning')

  const hook = fs.readFileSync(path.resolve('src/renderer/src/components/useShelfPointerDrag.ts'), 'utf8')
  assert.ok(hook.includes("'contextmenu', blockEvent") && hook.includes("'selectstart', blockEvent"), 'hook blocks contextmenu and selectstart')
  assert.ok(hook.includes("'touchmove', onTouchMove, { passive: false, capture: true }"), 'touch drag uses non-passive touchmove')
  assert.ok(hook.includes("'touchend', onTouchEnd") && hook.includes("'touchcancel', onCancel"), 'touch drag finishes on touchend and touchcancel')

  const mobile = fs.readFileSync(path.resolve('src/mobile/components/MobileBookshelf.tsx'), 'utf8')
  assert.ok(mobile.includes('dismissNativeTextSelection') && mobile.includes("from '../nativeBridge'"), 'drag start dismisses native selection')
  assert.ok(mobile.includes('onDragStart:') && mobile.includes('m-shelf-root'), 'drag start hook and shelf root class are wired')
  assert.ok(mobile.includes('onContextMenu={(event) => event.preventDefault()}'), 'mobile cards block the native context menu')
})

test('Android SQLite v6 DocSite schema, FTS4 full-site search, and PluginStore sites:profile wiring', () => {
  const dbKt = fs.readFileSync(path.resolve('android/app/src/main/java/com/moonbeam/reader/LibraryDatabase.kt'), 'utf8')
  const pluginKt = fs.readFileSync(path.resolve('android/app/src/main/java/com/moonbeam/reader/PluginStore.kt'), 'utf8')
  const fnBody = (src, signature) => {
    const start = src.indexOf(signature)
    assert.ok(start >= 0, `missing ${signature}`)
    const next = src.indexOf('\n    fun ', start + signature.length)
    const nextPrivate = src.indexOf('\n    private fun ', start + signature.length)
    const ends = [next, nextPrivate].filter(i => i > start)
    return src.slice(start, ends.length ? Math.min(...ends) : src.length)
  }

  assert.ok(dbKt.includes('null, 6)'), 'Android SQLiteOpenHelper is schema v6')
  const onCreate = fnBody(dbKt, 'override fun onCreate(')
  const upgrade = fnBody(dbKt, 'override fun onUpgrade(')
  assert.ok(onCreate.includes('CREATE TABLE IF NOT EXISTS doc_sites'), 'onCreate creates doc_sites')
  assert.ok(onCreate.includes('createSiteTables(db)') && onCreate.includes('createChunkFts(db)'), 'onCreate creates site tables and FTS4')
  assert.ok(upgrade.includes('if (oldVersion < 6)') && upgrade.includes('upgradeToSiteSchema(db)'), 'onUpgrade migrates older installs to v6')
  const siteSchema = fnBody(dbKt, 'private fun upgradeToSiteSchema(')
  for (const step of ['addColumnIfMissing(db, "documents", "site_id"', 'createSiteTables(db)', 'rebuildChatTablesForSites(db)', 'createChunkFts(db)', 'backfillChunkFts(db)']) {
    assert.ok(siteSchema.includes(step), `upgrade step ${step}`)
  }
  assert.ok(dbKt.includes('tutor_replays_v6') && dbKt.includes('ALTER TABLE chat_sessions_v6 RENAME TO chat_sessions'), 'chat_sessions rebuild preserves tutor replays')
  const sitesTables = fnBody(dbKt, 'private fun createSiteTables(')
  for (const table of ['site_nav_nodes', 'site_covers', 'site_assets']) assert.ok(sitesTables.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `site table ${table}`)
  for (const index of ['idx_site_nav_children', 'idx_site_nav_target', 'idx_site_assets_pending', 'idx_site_path', 'idx_site_order']) {
    assert.ok(dbKt.includes(index), `site index ${index}`)
  }
  assert.ok(dbKt.includes('CHECK ((doc_id IS NOT NULL) != (site_id IS NOT NULL))'), 'chat_sessions enforces exactly one owner')
  assert.ok(dbKt.includes('site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE') && dbKt.includes('source_removed INTEGER NOT NULL DEFAULT 0'), 'documents carries site columns')
  assert.ok(dbKt.includes('USING fts4(') && dbKt.includes('cjk_bigrams') && dbKt.includes('tokenize=unicode61'), 'FTS4 table with CJK bigram column')
  assert.ok(dbKt.includes('INSERT INTO doc_chunks_fts(docid, heading_path, content, cjk_bigrams)'), 'FTS rows keyed by explicit docid')
  assert.ok(dbKt.includes('private fun buildCjkBigrams(') && dbKt.includes('private fun tokenizeSiteQuery('), 'CJK bigram tokenizer matches siteDb.ts')

  const deleteBody = fnBody(dbKt, 'fun deleteDocument(')
  assert.ok(deleteBody.includes('purgeChunkFts("doc_id = ?", docId)'), 'deleteDocument purges FTS before cascade')
  assert.ok(fnBody(dbKt, 'fun replaceChunks(').includes('replaceChunksIn(docId, chunks)'), 'replaceChunks syncs FTS through replaceChunksIn')

  for (const method of ['listDocSites', 'getDocSite', 'listSitePages', 'siteNavChildren', 'siteNavTrail', 'getSiteBreadcrumb', 'siteNavEntries', 'siteNeighbors', 'siteSnapshot', 'beginSite', 'publishInitialPage', 'discardPendingSitePage', 'setInitialNavigation', 'isSiteLazyAssets', 'registerSiteAssets', 'getSiteAsset', 'listPendingSiteAssets', 'markSiteAssetCached', 'markSiteAssetUnavailable', 'pruneSiteAssets', 'hasSiteAssetFile', 'writeDirectSiteAsset', 'siteAssetRefs', 'startSiteStage', 'stageWriteAsset', 'stageWritePage', 'commitSiteStage', 'abortSiteStage', 'recoverSiteStages', 'getSiteDeleteSummary', 'deleteSiteRecords', 'cleanupSiteFiles', 'searchSiteChunks', 'getSiteTocSummary', 'getNeighborChunksWithTitles', 'readSiteCover', 'setSiteCover', 'resetSiteCover']) {
    assert.ok(dbKt.includes(`fun ${method}(`), `LibraryDatabase exposes ${method}`)
  }
  const search = fnBody(dbKt, 'fun searchSiteChunks(')
  assert.ok(search.includes('coerceIn(1, 20)') && search.includes('ftsSiteCandidates(') && search.includes('likeSiteCandidates('), 'search clamps limit and falls back to LIKE')
  assert.ok(search.includes('CASE WHEN instr(lower(d.title), ?) > 0') && search.includes('bm25') === false, 'title pass ranks by instr score')
  assert.ok(dbKt.includes('WITH RECURSIVE target AS'), 'nav trail uses the same recursive CTE as siteDb.ts')
  const commit = fnBody(dbKt, 'fun commitSiteStage(')
  assert.ok(commit.includes('journal.json') && commit.includes('finishSiteStage(dir)'), 'commit journals moves and always cleans up')
  assert.ok(commit.includes('站点版本已变化，请重新同步') && commit.includes('source_removed'), 'commit checks revision and retains referenced pages')
  assert.ok(dbKt.includes('.site-stage-'), 'stage directories use the .site-stage- prefix')
  const deleteRecords = fnBody(dbKt, 'fun deleteSiteRecords(')
  assert.ok(deleteRecords.includes("arrayOf(\"site\", siteId)") || deleteRecords.includes('"site", siteId'), 'delete removes owner=site shelf items')

  assert.ok(dbKt.includes("item_owner = 'site'") && dbKt.includes('FROM doc_sites WHERE doc_sites.id = shelf_group_items.item_id'), 'listShelfGroups includes site items')
  assert.ok(dbKt.includes('owner == "site"') && dbKt.includes('SELECT 1 FROM doc_sites WHERE id = ?'), 'owner-aware shelf/favorite/rename paths')
  assert.ok(dbKt.includes('WHERE documents.site_id IS NULL') && dbKt.includes('documents.site_id IS NULL OR documents.file_path IS NOT NULL'), 'standalone vs site document visibility')
  assert.ok(dbKt.includes('session_site_id') && dbKt.includes('d.title AS doc_title'), 'chat messages join site session and document titles')

  assert.ok(pluginKt.includes('"reader:control", "sites:profile"'), 'PluginStore allows sites:profile')
  assert.ok(pluginKt.includes('siteProfiles') && pluginKt.includes('必须在 permissions 中包含 sites:profile'), 'manifest validates siteProfiles against permissions')
  assert.ok(pluginKt.includes('private fun validateSiteProfileJson(') && pluginKt.includes('站点画像必须声明安全的相对 .js 适配器路径'), 'profile JSON validation mirrors shared/plugins.ts')
  assert.ok(pluginKt.includes('private fun validateProfileAssets(') && pluginKt.includes('val profileAssets = validateProfileAssets('), 'install validates and copies profiles and adapters')
  assert.ok(pluginKt.includes('httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/$encodedProfile"') && pluginKt.includes('httpGet("https://raw.githubusercontent.com/$repo/$resolvedBranch/$encodedAdapter"'), 'GitHub installs fetch Uri-encoded profiles and adapters')
  assert.ok(pluginKt.includes('fun listEnabledSiteProfiles(): JSONArray') && pluginKt.includes('prof.put("adapterCode"') && pluginKt.includes('pluginSafeMode'), 'listEnabledSiteProfiles loads adapter code and honors safe mode')
})

test('Android native DocSite host: SSRF HTTP, on-demand/batch image cache, sandboxed WebView renderer, cross-page AI tutor, and MainActivity channels', () => {
  const dir = 'android/app/src/main/java/com/moonbeam/reader/'
  const readLf = (f) => fs.readFileSync(path.resolve(f), 'utf8').replace(/\r\n/g, '\n')
  const http = readLf(dir + 'SiteHttpClient.kt')
  const cache = readLf(dir + 'SiteAssetCache.kt')
  const render = readLf(dir + 'SiteRenderHost.kt')
  const llm = readLf(dir + 'LlmClient.kt')
  const main = readLf(dir + 'MainActivity.kt')
  const db = readLf(dir + 'LibraryDatabase.kt')

  // SiteHttpClient: SSRF blocklist, scheme and credential checks, manual redirects, caps, cancellation.
  for (const range of ['0.0.0.0', '10.0.0.0', '100.64.0.0', '127.0.0.0', '169.254.0.0', '172.16.0.0', '192.0.0.0', '192.0.2.0', '192.88.99.0', '192.168.0.0', '198.18.0.0', '198.51.100.0', '203.0.113.0', '224.0.0.0', '240.0.0.0']) {
    assert.ok(http.includes(`"${range}"`), `IPv4 blocklist includes ${range}`)
  }
  for (const range of ['fc00::', 'fe80::', 'ff00::', '2001:db8::']) assert.ok(http.includes(`"${range}"`), `IPv6 blocklist includes ${range}`)
  assert.ok(http.includes('url.userInfo != null') && http.includes('url.protocol != "http" && url.protocol != "https"'), 'SSRF rejects credentials and non-http schemes')
  assert.ok(http.includes('InetAddress.getAllByName') && http.includes('explicit && isLanAddress(it)'), 'every resolved address is checked, LAN only for the declared origin')
  assert.ok(http.includes('conn.instanceFollowRedirects = false') && http.includes('for (hop in 0..MAX_REDIRECTS)') && http.includes('checkHostSafety(current, explicitLanOrigin, taskId)'), 'redirects are followed manually and revalidated per hop')
  assert.ok(http.includes('"Accept-Encoding", "gzip"') && http.includes('GZIPInputStream') && http.includes('MoonBeam-Android/${BuildConfig.VERSION_NAME}'), 'gzip decoding and app User-Agent')
  assert.ok(http.includes('If-None-Match') && http.includes('If-Modified-Since') && http.includes('code == 304'), 'conditional GET from stamps')
  assert.ok(http.includes('"errorCode", "ENOENT"') && http.includes('code == 404 || code == 410'), '404/410 come back as structured results')
  assert.ok(http.includes('fun cancelTask(taskId: String)') && http.includes('it.disconnect()') && http.includes('checkCancelled(taskId)'), 'cancelTask disconnects in-flight sockets and reads check cancellation')
  assert.ok(http.includes('ConcurrentHashMap<String, CopyOnWriteArrayList<HttpURLConnection>>') || http.includes('CopyOnWriteArrayList<HttpURLConnection>'), 'active connections tracked per task')
  assert.ok(http.includes('fun detectImageMime(bytes: ByteArray)') && http.includes('fun imageExtension(mime: String, bytes: ByteArray)'), 'magic-byte helpers are exposed')
  for (const sig of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/svg+xml']) assert.ok(http.includes(`"${sig}"`), `magic-byte MIME ${sig}`)

  // SiteAssetCache: dedupe, magic validation, permanent failures, atomic write, bounded batch with progress/cancel.
  assert.ok(cache.includes('ConcurrentHashMap<String, CompletableFuture<CachedAsset?>>') && cache.includes('fun fetchAssetOnDemand(siteId: String, stored: String): CachedAsset?'), 'on-demand fetch deduplicates per asset')
  assert.ok(cache.includes('db.getSiteAsset(siteId, stored)') && cache.includes('row.optInt("cached") == 2') && cache.includes('markSiteAssetUnavailable'), 'unavailable assets are remembered')
  assert.ok(cache.includes('explicitLanOrigin') && cache.includes('kind != "external"'), 'site and origin assets may use the declared LAN origin, external ones may not')
  assert.ok(cache.includes('detectImageMime(bytes)') && cache.includes('File(dest.parentFile, "$stored.${UUID.randomUUID()}.tmp")') && cache.includes('temp.renameTo(dest)'), 'atomic write after magic-byte validation')
  assert.ok(cache.includes('fun cacheSiteAssets(siteId: String, onProgress: (JSONObject) -> Unit): JSONObject') && cache.includes('CACHE_CONCURRENCY = 6') && cache.includes('"cancelled"') && cache.includes('250'), 'batch cache is bounded, throttles progress, and reports cancellation')
  assert.ok(cache.includes('fun cancelSiteCache(siteId: String)') && cache.includes('http.cancelTask(active.taskId)') && cache.includes('http.clearTask(active.taskId)') && cache.includes('ActiveCache(AtomicBoolean(false), "cache:$siteId:'), 'cancelSiteCache interrupts the unique batch task and each run clears its own task')

  // SiteRenderHost: serialized renders, SSRF-checking intercept, JS completion bridge, recycle policy.
  assert.ok(render.includes('Executors.newSingleThreadExecutor()') && render.includes('coordinator.submit'), 'renders are serialized on one coordinator thread')
  assert.ok(render.includes('javaScriptEnabled = true') && render.includes('domStorageEnabled = false') && render.includes('allowFileAccess = false') && render.includes('allowContentAccess = false') && render.includes('mediaPlaybackRequiresUserGesture = true'), 'WebView sandbox settings')
  assert.ok(render.includes('setAcceptThirdPartyCookies(view, false)') && render.includes('layout(0, 0, RENDER_WIDTH, RENDER_HEIGHT)'), 'third-party cookies off and offscreen layout')
  assert.ok(render.includes('override fun shouldInterceptRequest(') && render.includes('SiteHttpClient.isHostSafe(url, req.explicitLanOrigin)') && render.includes('forbidden()'), 'every sub-resource passes the SSRF check')
  assert.ok(render.includes('request.isForMainFrame') && render.includes('originKey(url) != req.scopeOrigin') && render.includes('url.path.startsWith(prefix)'), 'main-frame requests must stay in the scope origin and prefix')
  assert.ok(render.includes('override fun shouldOverrideUrlLoading(') && render.includes('onReceivedHttpError') && render.includes('404 || code == 410'), 'navigation and HTTP error handling')
  assert.ok(render.includes('window.__MB_RENDER_DONE__') && render.includes('window.__MB_RENDER_ERR__') && render.includes('@JavascriptInterface'), 'async JS result returns through the bridge callbacks')
  assert.ok(render.includes('const deadline = Date.now() + 4500') && render.includes('if (++clicks > 40) break') && render.includes('Math.min(3000') || render.includes('coerceIn(50, 3000)'), 'ready/settle/expand loop matches siteBrowser.ts')
  assert.ok(render.includes('RECYCLE_AFTER_RENDERS = 25') && render.includes('IDLE_CLOSE_MS = 20_000L') && render.includes('RENDER_TIMEOUT_MS = 15_000L'), 'recycle and timeout policy')
  assert.ok(render.includes('fun dispose()') && render.includes('fun cancelTask(taskId: String)') && render.includes('webView?.destroy') || render.includes('it.destroy()'), 'dispose and cancel clean up the WebView')
  assert.ok(render.includes('finalUrl') && render.includes('浏览器渲染跳转到允许来源之外'), 'final URL stays inside the scope origin')

  // LlmClient: site-scoped tutor branch with cross-page context and [原文 N] evidence.
  assert.ok(llm.includes('val siteId = session.opt("siteId") as? String') && llm.includes('startSiteTutorChat('), 'site-scoped sessions branch before document validation')
  assert.ok(llm.includes('当前文档站：《') && llm.includes('当前页：《') && llm.includes('引用原文时统一使用对应的 [原文 N]（按本轮编号从 1 开始）'), 'site prefix and policy text match siteTutor.ts')
  assert.ok(llm.includes('db.searchSiteChunks(siteId, retrievalQuery, 8)') && llm.includes('db.getNeighborChunksWithTitles(docId, indices.toList())') && llm.includes('db.getSiteBreadcrumb(siteId, activeDocId)') && llm.includes('db.siteNeighbors(activeDocId)'), 'cross-page retrieval and neighbors')
  assert.ok(llm.includes('put("siteRevision", site.optInt("revision", 0))') && llm.includes('put("docTitle", docTitle)') && llm.includes('"$docTitle · $headingPath"') || llm.includes('"$docTitle · $headingPath"') || llm.includes('" · $headingPath"'), 'evidence carries docTitle, headingPath, and siteRevision')
  assert.ok(llm.includes('private fun headingOf(chunk: JSONObject)') && llm.includes('val heading = headingOf(chunk)'), 'headingPath null is not read as the string "null"')
  assert.ok(llm.includes('db.addChatMessage(sessionId, activeDocId, "user"') && llm.includes('db.addChatMessage(sessionId, activeDocId, "assistant"'), 'messages record the active page within the site session')

  // MainActivity: dedicated executor, startup recovery, dispose, on-demand image proxy, owner-aware and site channels.
  assert.ok(main.includes('siteNetExecutor = Executors.newFixedThreadPool(12)') && main.includes('siteNetMethods = setOf("site-http:fetch", "site:cache-assets", "site-render:page")'), 'site network calls use a dedicated pool')
  assert.ok(main.includes('ioExecutor.execute { db.recoverSiteStages() }') && main.includes('siteRenderHost.dispose()'), 'stage recovery on startup and renderer disposal on destroy')
  assert.ok(main.includes('siteAssetCache.fetchAssetOnDemand(siteAsset.groupValues[1], stored)') && main.includes('Regex("^files/site-([^/'), 'serveUserAsset proxies missing site assets on demand')
  assert.ok(main.includes('"site" -> db.setSiteCover(targetId, out.toByteArray())'), 'cover picker writes site covers')
  assert.ok(main.includes('val owner = args.optString(1, "document")') && main.includes('if (owner == "site") "site" else "doc"'), 'doc:choose-cover accepts an owner')
  for (const channel of ['site:list', 'site:get', 'site:pages', 'site:nav-trail', 'site:nav-children', 'site:neighbors', 'site:search', 'site:toc-summary', 'site:delete-summary', 'site:delete', 'site:cache-assets', 'site:cancel-cache', 'plugin:list-site-profiles', 'site-http:fetch', 'site-http:cancel', 'site-render:page', 'site-render:cancel', 'site-store:begin', 'site-store:snapshot', 'site-store:nav-entries', 'site-store:is-lazy', 'site-store:has-asset', 'site-store:write-asset', 'site-store:publish-initial', 'site-store:discard-pending', 'site-store:set-initial-nav', 'site-store:register-assets', 'site-store:prune-assets', 'site-store:asset-refs', 'site-store:stage-start', 'site-store:stage-write-asset', 'site-store:stage-write-page', 'site-store:stage-commit', 'site-store:stage-abort', 'doc:get']) {
    assert.ok(main.includes(`"${channel}" ->`), `MainActivity dispatches ${channel}`)
  }
  assert.ok(main.includes('args.optString(2, "document") == "site"') && main.includes('db.readSiteCover(') && main.includes('db.resetSiteCover('), 'owner-aware cover channels')
  assert.ok(main.includes('args.optString(2, "document"))') && main.includes('args.optString(1, "document"))') && main.includes('args.optString(2, "document")\n'), 'owner-aware favorite, rename, and chat channels')
  assert.ok(main.includes('sendNativeEvent("site:progress"'), 'batch cache progress is forwarded as site:progress events')

  // LibraryDatabase: CJK bigrams cover heading path and content (Desktop db.ts parity).
  assert.ok(db.includes('buildCjkBigrams("${headingPath.orEmpty()} $content")'), 'indexChunkFts bigrams include the heading path')
  assert.ok(db.includes('buildCjkBigrams("$heading ${c.getString(2) ?: ""}")'), 'FTS backfill bigrams include the heading path')
})

test('Android site task lifecycle: batch cache runs get unique task ids, renders count on the main thread, and cancelled task sets stay bounded', () => {
  const dir = 'android/app/src/main/java/com/moonbeam/reader/'
  const http = fs.readFileSync(path.resolve(dir + 'SiteHttpClient.kt'), 'utf8')
  const cache = fs.readFileSync(path.resolve(dir + 'SiteAssetCache.kt'), 'utf8')
  const render = fs.readFileSync(path.resolve(dir + 'SiteRenderHost.kt'), 'utf8')

  assert.ok(http.includes('fun clearTask(taskId: String)') && http.includes('MAX_TRACKED_TASKS = 128') && http.includes('Collections.synchronizedSet'), 'cancelled-task set is bounded and clearable')
  assert.ok(!http.includes('if (taskId != null) cancelledTasks.remove(taskId)'), 'fetch does not drop a task cancellation between queued requests')
  assert.ok(cache.includes('private data class ActiveCache(val cancelled: AtomicBoolean, val taskId: String)'), 'batch runs carry their own cancel flag and task id')
  assert.ok(!cache.includes('fetchDeduplicated(siteId, stored, "cache:$siteId")'), 'batch fetches no longer share one task id per site')
  assert.ok(render.includes('SiteHttpClient.newBoundedTaskSet()') && !render.includes('cancelledTasks.remove(taskId)'), 'render cancellation persists across queued pages in a bounded set')
  assert.ok(render.includes('main.post {') && render.includes('renderCount++'), 'render counter is updated on the main thread')
})

test('Mobile DocSite bridge, shared-engine Android adapters, and bookshelf alignment', () => {
  const mobile = (p) => fs.readFileSync(path.resolve('src/mobile/' + p), 'utf8')
  const platformSrc = mobile('sites/webSitePlatform.ts')
  const sourceSrc = mobile('sites/androidSiteSource.ts')
  const storeSrc = mobile('sites/androidSiteStore.ts')
  const tasksSrc = mobile('sites/androidSiteTasks.ts')
  const bridgeSrc = mobile('nativeBridge.ts')
  const appSrc = mobile('MobileApp.tsx')
  const bookshelfSrc = mobile('components/MobileBookshelf.tsx')
  const cssSrc = mobile('styles/mobile.css')
  const sha256Src = fs.readFileSync(path.resolve('src/shared/sites/sha256.ts'), 'utf8')

  // Shared pure-JS SHA-256: one implementation, no Node built-ins, reused by the web platform and the tests.
  assert.ok(!/node:|Buffer/.test(sha256Src), 'sha256.ts has no Node dependencies')
  assert.ok(sha256Src.includes('export function sha256Hex('), 'sha256.ts exports sha256Hex')
  assert.ok(fs.readFileSync(path.resolve('src/shared/sites/platform.ts'), 'utf8').includes("export { sha256Hex } from './sha256'"), 'platform.ts re-exports the shared sha256')
  assert.ok(fs.readFileSync(path.resolve('tests/docsite.test.mjs'), 'utf8').includes("ssrLoadModule('/src/shared/sites/sha256.ts')"), 'docsite tests use the shared sha256')
  assert.ok(platformSrc.includes("from '../../shared/sites/sha256'") && platformSrc.includes('new DOMParser().parseFromString(html, \'text/html\')') && platformSrc.includes("parseFromString(xml, 'text/xml')"), 'web platform uses DOMParser html and xml')
  assert.ok(platformSrc.includes('randomUUID') && platformSrc.includes('getRandomValues') && platformSrc.includes('BASE64_CHUNK') && platformSrc.includes('export function encodeBase64('), 'web platform uuid fallback and chunked base64')

  // Android source: native fetch, scope rules, 404/410 as ENOENT, image magic bytes.
  assert.ok(sourceSrc.includes("'site-http:fetch'") && sourceSrc.includes('limitActive(downloadSlots)'), 'source fetches through native site-http with bounded concurrency')
  assert.ok(sourceSrc.includes("withCode(new Error(`无法读取 ${label}（HTTP ${res.status}）`), 'ENOENT')"), 'missing resources carry the ENOENT code')
  assert.ok(sourceSrc.includes("'ERR_OUT_OF_SCOPE'") && sourceSrc.includes('请求超出文档站来源或路径范围'), 'out-of-scope requests fail like Desktop')
  assert.ok(sourceSrc.includes('detectImageMime(bytes)') && sourceSrc.includes('imageExtension(probed, bytes)'), 'images validated by magic bytes')
  assert.ok(sourceSrc.includes('explicitLanOrigin: kind === \'external-image\' ? null : origin') && sourceSrc.includes('sameOriginOnly: sameOriginKind'), 'LAN origin and same-origin rules per request kind')
  assert.ok(sourceSrc.includes("'site-render:page'") && sourceSrc.includes('scopeOrigin: req.scopeOrigin'), 'renderer goes through the native sandbox')
  assert.ok(sourceSrc.includes('export async function openAndroidSiteSource(') && sourceSrc.includes('export function createAndroidSiteSourceForRoot('), 'import and resync open sources')

  // Store: every native channel the shared engine needs, with beginSite scoping and the single stage commit.
  for (const channel of ['site-store:begin', 'site:get', 'site:list', 'site:pages', 'site-store:snapshot', 'site-store:nav-entries', 'site-store:is-lazy', 'site-store:has-asset', 'site-store:write-asset', 'site-store:publish-initial', 'site-store:discard-pending', 'site-store:set-initial-nav', 'site-store:register-assets', 'site-store:prune-assets', 'site:delete', 'site-store:stage-start', 'site-store:stage-write-asset', 'site-store:stage-write-page', 'site-store:stage-commit', 'site-store:stage-abort', 'site-store:asset-refs']) {
    assert.ok(storeSrc.includes(`'${channel}'`), `store calls ${channel}`)
  }
  assert.ok(storeSrc.includes('scoped: typeof pageId === \'function\''), 'beginSite scopes ids only for scoped profiles')
  assert.ok(storeSrc.includes('stageId, siteId') || (storeSrc.includes('stageId: this.stageId') && storeSrc.includes('changesJson') && storeSrc.includes('lazyRegistrationsJson') && storeSrc.includes('pruneLazy')), 'commit sends the full native payload')
  assert.ok(storeSrc.includes('finally {\n      this.onDone()') || storeSrc.includes('this.onDone()'), 'stage slot is released after commit or abort')

  // Tasks: profile loading, cancellation wiring, bounded delete wait, and engine entry points.
  assert.ok(tasksSrc.includes("'plugin:list-site-profiles'") && tasksSrc.includes('importDocSiteCore(') && tasksSrc.includes('resyncDocSiteCore('), 'tasks load profiles and run the shared engine')
  assert.ok(tasksSrc.includes("taskId: `import:${requestId}`") && tasksSrc.includes("taskId: `sync:${siteId}:${Date.now()}`"), 'import and sync task ids')
  assert.ok(tasksSrc.includes("'site-http:cancel'") && tasksSrc.includes("'site-render:cancel'") && tasksSrc.includes('WRITER_SETTLE_MS'), 'abort cancels native work and deletion waits for writers')
  assert.ok(tasksSrc.includes("invokeNative('site:delete'") && tasksSrc.includes("'site:get'"), 'delete and reload use native channels')

  // Bridge: real DocSite methods, progress routing, and owner forwarding on every owner-aware method.
  assert.ok(bridgeSrc.includes("channel === 'site:progress'") && bridgeSrc.includes('siteProgressListeners') && bridgeSrc.includes('function emitSiteProgress('), 'site progress events reach listeners')
  for (const method of ['onSiteProgress', 'listDocSites', 'listSitePages', 'resyncSite', 'cancelSiteSync', 'getSiteDeleteSummary', 'deleteSite', 'listSiteNavTrail', 'listSiteNavChildren', 'getSiteNeighbors', 'searchSiteChunks', 'getSiteTocSummary', 'importSiteUrl', 'cancelSiteImport', 'cacheSiteAssets', 'cancelSiteAssetCache', 'getDocument']) {
    assert.ok(bridgeSrc.includes(`    ${method}:`), `window.api implements ${method}`)
  }
  assert.ok(bridgeSrc.includes("'doc:set-favorite', [docId, isFavorite, owner]") && bridgeSrc.includes("'doc:rename', [docId, title, owner]") && bridgeSrc.includes("'doc:choose-cover', [docId, owner]") && bridgeSrc.includes("'doc:read-cover', [docId, coverId, owner]") && bridgeSrc.includes("'doc:reset-cover', [docId, owner]"), 'document owner forwarding')
  assert.ok(bridgeSrc.includes("'shelf-group:set-item-groups', [itemId, groupIds, owner]") && bridgeSrc.includes("'chat:sessions', [docId, owner]") && bridgeSrc.includes("'chat:create', [docId, null, owner]"), 'shelf and chat owner forwarding')
  assert.ok(bridgeSrc.includes("'site:cache-assets'") && bridgeSrc.includes("'site:cancel-cache'") && bridgeSrc.includes("'site:search'") && bridgeSrc.includes("'site:toc-summary'"), 'DocSite bridge channels')

  // MobileApp: uses the shared renderer hook, keeps refs synced, and routes owner-aware actions.
  assert.ok(appSrc.includes("import { useDocSite } from '../renderer/src/hooks/useDocSite'") && appSrc.includes('} = useDocSite({'), 'mobile app uses the shared DocSite hook')
  assert.ok(appSrc.includes('activeDocIdRef.current = activeDoc?.id') && appSrc.includes('openDocRef.current = openDoc'), 'refs stay in sync with the active document')
  assert.ok(appSrc.includes('const handleOpenSite = useCallback(') && appSrc.includes('const handleDeleteSite = useCallback(') && appSrc.includes('const handleDeleteSite = useCallback('), 'site open and delete flows')
  assert.ok(appSrc.includes("owner: ShelfOwner = 'document'") && appSrc.includes("updateSiteCover(docId, coverId)") && appSrc.includes("updateSiteTitle(docId, saved)"), 'owner-aware cover and rename update sites')
  assert.ok(appSrc.includes('sites={sites}') && appSrc.includes('onImportUrl={importSiteUrl}') && appSrc.includes('onDeleteSite={(siteId) => void handleDeleteSite(siteId)}'), 'bookshelf receives DocSite props')

  // Bookshelf: html format, unified entries, import chooser and paste sheet, site actions, delete confirmation.
  assert.ok(bookshelfSrc.includes("{ value: 'html', label: '文档站' }"), 'format filter includes DocSite')
  assert.ok(bookshelfSrc.includes('type ShelfEntry =') && bookshelfSrc.includes('function entryInScope(') && bookshelfSrc.includes('filterShelfFoldersAndItems({'), 'unified documents and sites share filters and folders')
  assert.ok(bookshelfSrc.includes('const MobileSiteCard') && bookshelfSrc.includes('useItemCoverSrc({ id: site.id, coverId: site.coverId, owner: \'site\' })'), 'site card with custom cover support')
  assert.ok(bookshelfSrc.includes('导入内容') && bookshelfSrc.includes('粘贴链接') && bookshelfSrc.includes('取消导入') && bookshelfSrc.includes('m-site-import-banner'), 'import chooser, paste sheet, cancel, and active-import banner')
  assert.ok(bookshelfSrc.includes('缓存离线图片（待缓存') && bookshelfSrc.includes('管理分组') && bookshelfSrc.includes("owner: 'site' as ShelfOwner"), 'site action sheet routes owner-aware actions')
  assert.ok(bookshelfSrc.includes('将删除 ${siteDeleteSummary.pages} 个页面') && bookshelfSrc.includes('getSiteDeleteSummary(site.id)'), 'delete confirmation shows the summary')
  assert.ok(bookshelfSrc.includes('dragging?.payload.owner === \'site\'') && bookshelfSrc.includes('const beginSiteDrag'), 'long-press drag supports sites')
  assert.ok(!bookshelfSrc.includes('payload.doc'), 'drag payload no longer assumes a document')

  // Styling for the new surfaces.
  for (const selector of ['.m-site-cover', '.m-site-art', '.m-site-import-banner', '.m-import-option', '.m-link-cap.is-native', '.m-site-delete-summary']) {
    assert.ok(cssSrc.includes(selector), `mobile.css styles ${selector}`)
  }
})

test('Mobile DocSite source keeps Desktop origin and entry rules, and folders show site covers', () => {
  const sourceSrc = fs.readFileSync(path.resolve('src/mobile/sites/androidSiteSource.ts'), 'utf8').replace(/\r\n/g, '\n')
  const bookshelfSrc = fs.readFileSync(path.resolve('src/mobile/components/MobileBookshelf.tsx'), 'utf8').replace(/\r\n/g, '\n')

  assert.ok(sourceSrc.includes('const originImageAllowed = (url: URL) =>\n    url.origin === root.origin && !url.username && !url.password && safePath(url)'), 'origin images stay on the scope origin with safe paths')
  assert.ok(sourceSrc.includes("const sameOriginKind = kind !== 'external-image'"), 'origin images are same-origin only on the native fetch')
  assert.ok(sourceSrc.includes('const customEntry = Boolean(rawEntry)') && sourceSrc.includes('[rawEntry!, new URL(\'index.html\', root), root]'), 'a pasted page entry is tried before index.html')
  assert.ok(sourceSrc.includes('const rawEntry = new URL(rawUrl)') && sourceSrc.includes('createAndroidSiteSource(root, { taskId, invokeNative, signal }, rawEntry)'), 'openAndroidSiteSource passes the cleaned entry URL')

  assert.ok(bookshelfSrc.includes('function MobileFolderMiniTile({ entry }: { entry: ShelfEntry })'), 'folder tiles accept any shelf entry')
  assert.ok(bookshelfSrc.includes('owner: \'site\'') && bookshelfSrc.includes('<Globe size={10} strokeWidth={1.5} />'), 'site folder tiles show the custom cover or a globe')
  assert.ok(bookshelfSrc.includes('members: ShelfEntry[]') && bookshelfSrc.includes('.filter((entry): entry is ShelfEntry => entry !== null)'), 'folders resolve members by declared owner')
  assert.ok(bookshelfSrc.includes("dragging.payload.format === 'html' ? <Globe size={14} strokeWidth={1.5} />"), 'drag ghost shows the globe for sites')
})

test('Mobile DocSite reader: site nav drawer, full-site search, internal links, site-scoped AI continuity, cross-page evidence jump, and plugin sites:profile UI', () => {
  const mobile = (p) => fs.readFileSync(path.resolve('src/mobile/' + p), 'utf8').replace(/\r\n/g, '\n')
  const app = mobile('MobileApp.tsx')
  const reader = mobile('components/MobileReader.tsx')
  const flow = mobile('components/MobileFlowReader.tsx')
  const plugins = mobile('components/MobilePluginsSheet.tsx')
  const css = mobile('styles/mobile.css')
  const shared = fs.readFileSync(path.resolve('src/shared/plugins.ts'), 'utf8')

  // MobileApp: site-keyed reader, same-site continuity, owner-aware chat calls, fragment routing.
  assert.ok(app.includes('key={activeDoc.siteId ? `site:${activeDoc.siteId}` : activeDoc.id}'), 'reader keeps one mount per site')
  assert.ok(app.includes('const sameSite = Boolean(prevSiteId && doc.siteId && prevSiteId === doc.siteId)'), 'same-site page switches are detected')
  assert.ok(app.includes('if (!sameSite) {') && app.includes('setChatSessions([])') && app.includes('setChatMessages([])'), 'chat state is cleared only when the site changes')
  assert.ok(app.includes('// The site conversation and any live stream carry over, but notes belong to the page.'), 'same-site switch keeps the conversation and live stream')
  assert.ok(app.includes('function chatTarget(doc: DocumentRecord): [string, ShelfOwner]') && app.includes("doc.siteId ? [doc.siteId, 'site'] : [doc.id, 'document']"), 'site pages use the site as the chat owner')
  assert.ok(app.includes('window.api.listChatSessions(target, owner)') && app.includes('window.api.createChatSession(target, owner)') && app.includes('refreshChatSessions(...chatTarget(activeDoc))'), 'chat calls pass the owner')
  assert.ok(app.includes('abortPendingEvidenceJump(doc.id)') && app.includes('markSitePageOpened(doc, openedAt)') && app.includes('flushPendingEvidenceJump(doc.id)'), 'evidence jumps and page-open tracking run in openDoc')
  assert.ok(app.includes('const handleOpenSitePage = useCallback(') && app.includes('if (docId === activeDocRef.current?.id && fragment)'), 'same-page fragments re-scroll without reloading')
  assert.ok(app.includes("showToast('该页面尚未同步到本地')") && app.includes('window.api.openExternal(siteUrl)'), 'unsynced links fall back to the site URL in the browser')
  assert.ok(app.includes('onJumpToEvidence={handleJumpToEvidence}') && app.includes('onEvidenceJumpResult={handleEvidenceJumpResult}') && app.includes('evidenceJumpTarget={evidenceJumpTarget}'), 'evidence jump is wired into the reader')
  assert.ok(app.includes('onCurrentChunkChange={setActiveChunkIndex}') && app.includes('activeChunkIndex={activeChunkIndex}'), 'visible chunk is tracked for the tutor')

  // MobileFlowReader: site links, fragment candidates, external links, evidence jump, chunk report, removed notice, neighbors.
  assert.ok(flow.includes("link.getAttribute('data-linked-doc-id')") && flow.includes("link.getAttribute('data-linked-heading')") && flow.includes('onOpenSitePage(linkedDocId, fragment, siteUrl)'), 'internal site links use the engine attributes')
  assert.ok(!flow.includes('data-site-doc'), 'reader does not invent a data-site-doc attribute')
  assert.ok(flow.includes("const SITE_ANCHOR_PREFIX = 'site-anchor-'") && flow.includes('headingId.startsWith(SITE_ANCHOR_PREFIX)') && flow.includes('[data-heading-id="'), 'fragment jumps try the bare and site-anchor forms')
  assert.ok(flow.includes("if (fragment) jumpToHeadingId(decodeURIComponent(fragment))") && flow.includes('void window.api.openExternal(rawHref)'), 'in-page and external links are handled')
  assert.ok(flow.includes("import { computeViewportChunkIndex, locateEvidenceInSections } from '../../renderer/src/engine/evidenceLocator'"), 'evidence locator is shared with desktop')
  assert.ok(flow.includes("kind: 'evidence'; blockIndex: number") && flow.includes("setFlashBlock(hit.blockIndex)") && flow.includes("classList.add('m-evidence-flash')"), 'evidence jump flashes the located block')
  assert.ok(flow.includes('reportResult(true)') && flow.includes("reportResult(false)") && flow.includes('onEvidenceJumpResultRef.current?.(pending.nonce, { ok: true })'), 'evidence jump reports its outcome')
  assert.ok(flow.includes('const reportCurrentChunk = useCallback(') && flow.includes('onCurrentChunkChangeRef.current') && flow.includes('reportCurrentChunk()'), 'visible chunk is reported on scroll')
  assert.ok(flow.includes('className="m-site-removed-banner"') && flow.includes('该页面已从原文档站移除，因包含笔记或对话而保留离线副本。'), 'removed-source notice')
  assert.ok(flow.includes('className="m-site-neighbors"') && flow.includes('← 上一页') && flow.includes('下一页') && flow.includes('→'), 'prev/next footer')

  // MobileReader: site navigation drawer, page-switch reset that keeps the AI stream, tutor args, citations.
  assert.ok(reader.includes("import { SiteNavigation } from '../../renderer/src/components/SiteNavigation'") && reader.includes('<SiteNavigation'), 'site drawer uses the desktop navigation component')
  assert.ok(reader.includes("['site', 'toc', 'ai'] as const") && reader.includes("'站点目录' : tab === 'toc' ? '本页标题' : 'AI 导读'"), 'three site tabs')
  assert.ok(reader.includes("useState<'site' | 'toc' | 'ai'>(doc.siteId ? 'site' : 'toc')"), 'site tab is the default for DocSite pages')
  assert.ok(reader.includes('// Same-site page switches keep this component mounted, so reset only page-local state here.') && reader.includes('}, [doc.id])'), 'page-local state resets on doc change')
  const resetStart = reader.indexOf('// Same-site page switches keep')
  const resetEnd = reader.indexOf('  useEffect(() => {\n    if (!pendingSiteFragment')
  assert.ok(resetStart >= 0 && resetEnd > resetStart, 'page reset block is located')
  const resetBlock = reader.slice(resetStart, resetEnd)
  for (const aiField of ['setIsStreaming', 'setStreamingText', 'setStreamingSources', 'setStreamingStatus', 'setChatError', 'setChatInput', 'activeReqRef']) {
    assert.ok(!resetBlock.includes(aiField), `page reset leaves ${aiField} alone`)
  }
  assert.ok(reader.includes("setTocJumpTarget({ headingId: pendingSiteFragment.fragment, nonce: pendingSiteFragment.nonce })"), 'pending fragment scrolls the new page')
  assert.ok(reader.includes('activeDocId: doc.id') && reader.includes('currentChunkIndex: activeChunkIndex'), 'tutor request carries the active page and visible chunk')
  assert.ok(reader.includes('citationLabels={Object.fromEntries(') && reader.includes('onCitationClick={(index) =>'), 'inline [原文 N] citations are clickable')
  assert.ok(reader.includes('await onJumpToEvidence(ev)'), 'evidence click jumps through the shared handler')
  assert.ok(reader.includes("res.reason === 'removed' ? '引用所在页面已在最近同步中移除' : '原文内容已变化，无法定位该引用'"), 'friendly removed and changed toasts')
  assert.ok(reader.includes('className="m-evidence-strip"') && reader.includes('className="m-evidence-chip"'), 'collapsible evidence strip with chips')
  assert.ok(reader.includes('来自：《{msg.docTitle}》') && reader.includes('className="m-msg-page-badge"'), 'cross-page source badge')

  // Plugins: updated sites:profile description and adapter badge.
  assert.ok(shared.includes("'挂载额外文档站框架画像，在桌面端与 Android 端导入时运行适配器 .js 脚本以识别、枚举与提取正文'"), 'sites:profile is no longer desktop-only')
  assert.ok(!shared.includes('仅桌面端生效'), 'desktop-only wording removed')
  assert.ok(plugins.includes("includes('sites:profile')") && plugins.includes('文档站适配器') && plugins.includes('m-plugin-badge is-site-adapter'), 'adapter badge in installed and marketplace lists')

  // Styling for the reader surfaces.
  for (const selector of ['.site-navigation', '.site-tree-row', '.site-search-input', '.site-search-hit', '.site-neighbors', '.m-site-neighbors', '.m-site-removed-banner', '.m-evidence-flash', '.tutor-inline-cite', '.m-evidence-strip', '.m-evidence-chip', '.m-msg-page-badge']) {
    assert.ok(css.includes(selector), `mobile.css styles ${selector}`)
  }
  assert.ok(css.includes('@keyframes m-evidence-flash'), 'evidence flash has an animation')
})

test('Mobile DocSite reader 5B fixes: site session read-only, per-page notes, site-scoped session refresh, fragment readiness, navigation CSS, and single evidence strip', () => {
  const mobile = (p) => fs.readFileSync(path.resolve('src/mobile/' + p), 'utf8').replace(/\r\n/g, '\n')
  const app = mobile('MobileApp.tsx')
  const reader = mobile('components/MobileReader.tsx')
  const flow = mobile('components/MobileFlowReader.tsx')
  const css = mobile('styles/mobile.css')

  // Site sessions are not locked by the document hash.
  assert.ok(reader.includes('(!doc.siteId && activeSession.documentVersion && activeSession.documentVersion !== doc.fileHash)'), 'site sessions skip the document-version lock')
  assert.ok(reader.includes('activeSession.archivedAt !== null'), 'read-only check uses strict archive state')

  // Same-site switches reload this page's notes and keep the conversation.
  const sameSiteStart = app.indexOf('      if (sameSite) {')
  const sameSiteEnd = app.indexOf('        flushPendingEvidenceJump(doc.id)\n        return\n      }', sameSiteStart)
  assert.ok(sameSiteStart >= 0 && sameSiteEnd > sameSiteStart, 'same-site branch is located')
  const sameSiteBlock = app.slice(sameSiteStart, sameSiteEnd)
  assert.ok(sameSiteBlock.includes('setNotes([])') && sameSiteBlock.includes('window.api.listNotes(doc.id)') && sameSiteBlock.includes('if (epoch === navEpochRef.current) setNotes(noteList)'), 'same-site switch reloads per-page notes behind the epoch guard')
  for (const sessionState of ['setChatSessions', 'setChatMessages', 'setActiveSessionIdSynced', 'sessionEpochRef']) {
    assert.ok(!sameSiteBlock.includes(sessionState), `same-site switch leaves ${sessionState} alone`)
  }
  assert.ok(app.slice(sameSiteStart, sameSiteEnd + 60).includes('flushPendingEvidenceJump(doc.id)'), 'same-site switch still flushes the evidence jump')

  // Site session refresh uses the site owner after archive and delete.
  const archiveStart = app.indexOf('const handleArchiveSession')
  const deleteStart = app.indexOf('const handleDeleteSession')
  assert.ok(archiveStart >= 0 && deleteStart >= 0, 'archive and delete handlers exist')
  assert.ok(!app.includes('await refreshChatSessions(activeDoc.id)') && !app.includes('refreshChatSessions(activeDoc.id)\n'), 'no document-only session refresh remains')
  assert.ok(app.includes('await refreshChatSessions(...chatTarget(activeDoc))'), 'archive refreshes the site-scoped list')
  assert.ok(app.includes('const list = await refreshChatSessions(...chatTarget(activeDoc))'), 'delete refreshes the site-scoped list')

  // Unsynced internal links forward the site URL to the browser fallback.
  assert.ok(app.includes('async (docId: string, fragment?: string, siteUrl?: string) =>'), 'handleOpenSitePage accepts siteUrl')
  assert.ok(app.includes('onOpenSitePage={(docId, fragment, siteUrl) => void handleOpenSitePage(docId, fragment, siteUrl)}'), 'MobileReader receives siteUrl end-to-end')
  assert.ok(app.includes('handleSiteLinkMissing(siteUrl ?? null)'), 'missing target uses the forwarded site URL')
  assert.ok(flow.includes('onOpenSitePage?: (docId: string, fragment?: string, siteUrl?: string) => void'), 'reader callback type carries siteUrl')
  assert.ok(flow.includes("const siteUrl = link.getAttribute('data-site-url') ?? undefined") && flow.includes('onOpenSitePage(linkedDocId, fragment, siteUrl)'), 'reader forwards data-site-url')

  // Cross-page #fragment waits until the new page has parsed.
  assert.ok(flow.includes('if (!tocJumpTarget || loading) return') && flow.includes('if (handledTocNonceRef.current === tocJumpTarget.nonce) return'), 'TOC jump waits for parse and runs once per nonce')
  assert.ok(flow.includes('}, [tocJumpTarget, loading, jumpToHeadingId])'), 'TOC jump re-runs when loading finishes')
  assert.ok(flow.includes('const handledTocNonceRef = useRef<number | null>(null)'), 'TOC nonce ref is declared')

  // Evidence expansion is per message and renders once.
  assert.ok(reader.includes('const handleEvidenceClick = async (messageId: string, ev: DocumentEvidence)'), 'evidence click carries the message id')
  assert.ok(reader.includes('setEvidenceStripOpen((cur) => ({ ...cur, [messageId]: true }))'), 'failed jump expands only that message')
  assert.ok(!reader.includes('evidenceFocus'), 'global evidence focus state is gone')
  assert.ok(reader.includes('{evidenceStripOpen[msg.id] && msg.evidence.map((ev) => ('), 'excerpts render only for expanded messages')
  assert.ok(!reader.includes('className="m-tutor-evidence"'), 'duplicate evidence block is removed')
  assert.equal(reader.split('className="m-evidence-strip"').length - 1, 1, 'exactly one evidence strip renders')

  // Navigation drawer receives the current fragment and reuses the real AI and TOC branches.
  assert.ok(reader.includes("fragment={pendingSiteFragment?.docId === doc.id ? pendingSiteFragment.fragment : ''}"), 'drawer receives the pending fragment')
  assert.ok(!reader.includes('m-site-ai-hint'), 'static AI stub is gone')
  assert.ok(reader.includes("outlineTab === 'plugins' && !(doc.siteId && site)") && reader.includes("outlineTab === 'library' && !(doc.siteId && site)"), 'site pages fall through to the TOC and generator branch')
  assert.ok(reader.includes("{!(doc.siteId && site && siteTab === 'toc') && (") && reader.includes('AI 全文架构导读'), '本页标题 hides the AI outline card')
  assert.ok(reader.includes("{!(doc.siteId && site && siteTab === 'ai') && (") && reader.includes('文档目录 ('), 'AI 导读 hides the heading tree')
  assert.ok(reader.includes('生成导读') && reader.includes('handleGenerateOutline'), 'AI 导读 keeps its generator on site pages')

  // Hook order: the reset and fragment effects come after their state declarations.
  const evidenceStripDecl = reader.indexOf('const [evidenceStripOpen')
  const resetEffect = reader.indexOf('// Same-site page switches keep this component mounted')
  const fragmentEffect = reader.indexOf('if (!pendingSiteFragment || pendingSiteFragment.docId !== doc.id) return')
  assert.ok(evidenceStripDecl >= 0 && resetEffect > evidenceStripDecl, 'reset effect follows its state declarations')
  assert.ok(fragmentEffect > evidenceStripDecl, 'fragment effect follows its state declarations')

  // CSS uses the classes SiteNavigation actually renders, and the phantom selectors are gone.
  for (const selector of ['.site-navigation', '.site-search-box', '.site-search-icon', '.site-search-input', '.site-search-clear', '.site-search-results', '.site-search-status', '.site-search-list', '.site-search-hit', '.site-search-hit-title', '.site-search-hit-heading', '.site-search-hit-snippet', '.site-tree-scroll', '.site-tree-row', '.site-tree-group', '.site-tree-marker', '.site-tree-label', '.site-neighbors']) {
    assert.ok(css.includes(selector), `mobile.css styles ${selector}`)
  }
  for (const phantom of ['.site-nav {', '.site-nav-search', '.site-nav-tree', '.site-nav-row', '.site-nav-hit', '.site-nav-footer']) {
    assert.ok(!css.includes(phantom), `phantom selector ${phantom} is removed`)
  }
  assert.ok(css.includes('.site-tree-row[data-current]') && css.includes('.site-tree-label[aria-current]') && css.includes('.site-tree-label:disabled'), 'active and dimmed states use the component attributes')
})

test('Mobile DocSite import: no silent failure, error surfacing, native Fake-IP VPN verification, noDowngrade, and JSON-null-safe parsing', () => {
  const read = (p) => fs.readFileSync(path.resolve(p), 'utf8').replace(/\r\n/g, '\n')
  const app = read('src/mobile/MobileApp.tsx')
  const sheet = read('src/mobile/components/MobileBookshelf.tsx')
  const hook = read('src/renderer/src/hooks/useDocSite.ts')
  const http = read('android/app/src/main/java/com/moonbeam/reader/SiteHttpClient.kt')
  const render = read('android/app/src/main/java/com/moonbeam/reader/SiteRenderHost.kt')
  const cache = read('android/app/src/main/java/com/moonbeam/reader/SiteAssetCache.kt')
  const source = read('src/mobile/sites/androidSiteSource.ts')

  // Import path: the callback is passed directly, so a rejected import reaches the sheet.
  assert.ok(app.includes('onImportUrl={importSiteUrl}'), 'MobileApp passes the import callback without swallowing rejections')
  assert.ok(!app.includes('onImportUrl={(url) => void importSiteUrl(url)}') && !app.includes('onImportUrl={(url) => void docSite.importSiteUrl(url)}'), 'the silent void wrapper is gone')
  assert.ok(hook.includes('const id = safeRandomUuid()') && hook.includes('function safeRandomUuid(): string'), 'import id uses the safe UUID helper')
  assert.ok(!hook.includes('crypto.randomUUID()'), 'no bare crypto.randomUUID call remains in the hook')
  assert.ok(hook.includes("showToast(err instanceof Error ? err.message : String(err))"), 'toast shows the clean error message')

  // Sheet: awaits the import, keeps itself open until success, and surfaces failures.
  assert.ok(sheet.includes('onImportUrl: (url: string) => Promise<boolean>'), 'import callback is typed as async')
  assert.ok(sheet.includes('const pasteOpenRef = useRef(false)') && sheet.includes('pasteOpenRef.current = pasteOpen'), 'open state is mirrored for async failures')
  assert.ok(sheet.includes('const ok = await onImportUrl(url)') && sheet.includes('setPasteOpen(false)'), 'sheet closes only after a successful import')
  const submit = sheet.slice(sheet.indexOf('const submitPasteUrl'), sheet.indexOf('const shelfRootRef'))
  assert.ok(submit.indexOf('setPasteOpen(false)') > submit.indexOf('await onImportUrl(url)') && submit.indexOf('setPasteOpen(false)') > 0, 'sheet closes only after the import resolves')
  assert.ok(submit.includes('catch (err)') && submit.includes('setPasteError(message)') && submit.includes('if (!pasteOpenRef.current) onNotice?.(message)'), 'failures are shown in the sheet, or as a notice when it is dismissed')
  assert.ok(submit.includes("/^https?:\\/\\//i.test(url)") && submit.includes('parsed.username') && submit.includes("setPasteError('请输入 HTTP(S) 文档站地址')"), 'URL is validated for scheme and credentials')
  assert.ok(sheet.includes('onKeyDown={(event) => {') && sheet.includes("event.key === 'Enter'") && sheet.includes('disabled={Boolean(siteImport) || comicBusy}'), 'Enter submits and the input locks during import')
  assert.ok(sheet.includes('可关闭弹窗在后台继续导入'), 'user is told the import continues in the background')

  // Native: Fake-IP verification via DoH, descriptive transient errors, noDowngrade, and null-safe parsing.
  assert.ok(http.includes('fun optNonBlankString(obj: JSONObject, key: String): String?'), 'shared null-safe string helper exists')
  assert.ok(http.includes('val noDowngrade = req.optBoolean("noDowngrade", false)') && http.includes('文档站禁止从 HTTPS 降级重定向到 HTTP'), 'redirect hops refuse HTTPS downgrades')
  assert.ok(http.includes('FAKE_V4_NETS = listOf(InetAddress.getByName("198.18.0.0").address to 15)') && http.includes('FAKE_V6_NETS = listOf(InetAddress.getByName("fc00::").address to 18)'), 'Fake-IP ranges match the proxy defaults')
  assert.ok(http.includes('fun verifyPublicHostViaDoH(host: String, taskId: String?, isCancelled: (String?) -> Boolean): Boolean?'), 'DoH verification returns true, false, or indeterminate')
  for (const endpoint of ['https://1.1.1.1/dns-query', 'https://8.8.8.8/resolve', 'https://223.5.5.5/resolve']) {
    assert.ok(http.includes(`"${endpoint}"`), `DoH resolver ${endpoint} is configured`)
  }
  assert.ok(http.includes('val fakeIpSafeCache') && http.includes('FAKE_IP_CACHE_TTL_MS = 5 * 60 * 1000L') && http.includes('FAKE_IP_CACHE_CAP = 256'), 'Fake-IP verdicts are cached with a TTL and cap')
  assert.ok(http.includes('"ERR_DNS", "无法解析域名') && http.includes('"ERR_DNS", "代理/VPN 模式下无法校验'), 'resolution and indeterminate failures are transient ERR_DNS')
  assert.ok(http.includes('fun isIpLiteral(host: String): Boolean'), 'IP literals are never treated as Fake-IP domains')
  assert.ok(http.includes('fun checkHostSafety(') && http.includes('checkHostSafety(current, explicitLanOrigin, taskId)'), 'fetch uses the descriptive safety check')
  assert.ok(!http.includes('if (!isHostSafe(current, explicitLanOrigin))'), 'fetch no longer uses the boolean check')
  assert.ok(!/optString\("(taskId|explicitLanOrigin|allowedOrigin|referer|stamp)", ""\)\.ifBlank/.test(http), 'nullable request fields no longer use optString().ifBlank')
  assert.ok(render.includes('SiteHttpClient.optNonBlankString(req, "scopePrefix")') && render.includes('SiteHttpClient.optNonBlankString(req, "readySelector")') && render.includes('SiteHttpClient.optNonBlankString(req, "expandSelector")'), 'render host uses the null-safe reads')
  assert.ok(!/optString\("(scopePrefix|explicitLanOrigin|readySelector|expandSelector)"/.test(render), 'render host has no optString for nullable fields')
  assert.ok(cache.includes('SiteHttpClient.optNonBlankString(res, "contentType")') && cache.includes('contentType == "application/octet-stream"') && cache.includes('SiteHttpClient.optNonBlankString(row, "kind") ?: "external"'), 'asset cache reads contentType and kind null-safely')
  assert.ok(!cache.includes('res.optString("contentType"') && !cache.includes('row.optString("kind"'), 'asset cache has no JSON-null-unsafe optString for those fields')

  // Entry parity: cross-origin entry redirects, noSlash, rebase, and the final-URL scope check.
  assert.ok(source.includes('const entryRedirectAllowed = (url: URL) =>') && source.includes("!(root.protocol === 'https:' && url.protocol !== 'https:')"), 'entry redirects allow other origins but never HTTPS-to-HTTP')
  assert.ok(source.includes("const sameOriginKind = kind !== 'external-image' && kind !== 'entry'") && source.includes("noDowngrade: kind === 'entry' && target.protocol === 'https:'"), 'entry requests skip the same-origin pin and ask for no downgrade')
  assert.ok(source.includes("if (!allowed(finalUrl)) throw withCode(") , 'the final redirect target is scope-checked')
  assert.ok(source.includes('const noSlash = root.pathname.length > 1'), 'trailing-slash fallback is tried')
  assert.ok(source.includes('rebase(pathname: string)'), 'rebase mirrors Desktop')
})

test('Android cold start shows imported DocSites: boot and refresh both load sites, and the shelf counts them', () => {
  const app = fs.readFileSync(path.resolve('src/mobile/MobileApp.tsx'), 'utf8')
  const bookshelf = fs.readFileSync(path.resolve('src/mobile/components/MobileBookshelf.tsx'), 'utf8')

  // refreshLibrary: sites load in the same batch as documents and groups.
  const refreshStart = app.indexOf('const refreshLibrary = useCallback(async () => {')
  assert.ok(refreshStart >= 0, 'refreshLibrary is declared')
  const refreshBody = app.slice(refreshStart, app.indexOf('}, [setSites])', refreshStart))
  assert.ok(refreshBody.includes('window.api.listDocSites()'), 'refreshLibrary loads the DocSite list')
  assert.ok(refreshBody.includes('setSites(siteList)'), 'refreshLibrary stores the DocSite list')

  // Boot effect: sites load before the first shelf render, not after an unrelated refresh.
  const bootStart = app.indexOf('const [loadedSettings, list, siteList, groups] = await Promise.all([')
  assert.ok(bootStart >= 0, 'boot effect loads the DocSite list in its batch')
  const bootBody = app.slice(bootStart, app.indexOf('setShelfGroups(groups)', bootStart))
  assert.ok(bootBody.includes('window.api.listDocSites()'), 'boot effect requests the DocSite list')
  assert.ok(bootBody.includes('setSites(siteList)'), 'boot effect stores the DocSite list before the shelf renders')
  assert.ok(app.includes('}, [openDoc, refreshLibrary, setSites, showToast])'), 'boot effect depends on setSites')

  // Shelf: a site-only library is not reported as empty, and the all-count includes sites.
  assert.ok(bookshelf.includes('const totalShelfCount = docs.length + sites.length'), 'shelf totals documents and sites')
  assert.ok(bookshelf.includes('全部 ({totalShelfCount})'), 'the 全部 pill counts sites too')
  assert.ok(bookshelf.includes("{totalShelfCount === 0 ? '书架还是空的' : '没有匹配的文档'}"), 'empty-shelf title uses the combined count')
  assert.ok(bookshelf.includes('{totalShelfCount === 0 && ('), 'empty-shelf actions use the combined count')
  assert.ok(!bookshelf.includes('全部 ({docs.length})'), 'the document-only all-count is gone')
})
