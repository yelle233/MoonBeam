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

test('Unsaved model providers never inherit another provider credential', async () => {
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
  assert.ok(rightDrawerSrc.includes('tutor-provider-select') && rightDrawerSrc.includes('onSwitchProvider'))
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

test('PDF horizontal pan (#22), /models fetch (#19), active capture box (#18), and tutor full-text context (#20)', async () => {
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

  // #20: Tutor full-text context, long-doc degradation, and zero-recall fallback
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
  try {
    const { buildDocumentContextForTutor, buildTutorMessages } = await server.ssrLoadModule(
      '/src/renderer/src/engine/prompts.ts'
    )
    const shortChunks = [
      { id: 'c1', docId: 'd1', chunkIndex: 0, pageNumber: 1, headingPath: '第 1 页', content: 'Attention is all you need.' },
      { id: 'c2', docId: 'd1', chunkIndex: 1, pageNumber: 2, headingPath: '第 2 页', content: 'Self-attention connects all positions.' }
    ]
    const toc = [{ id: 't1', title: 'Introduction', level: 1, pageNumber: 1 }]

    const fullCtx = buildDocumentContextForTutor({
      toc,
      allChunks: shortChunks,
      retrievedChunks: [],
      outlineMd: null,
      includeFullText: true,
      maxFullTextChars: 500
    })
    assert.equal(fullCtx.mode, 'full')
    const fullJoined = fullCtx.sections.join('\n')
    assert.ok(fullJoined.includes('【文档全文】') && fullJoined.includes('Attention is all you need.'))

    const longCtx = buildDocumentContextForTutor({
      toc,
      allChunks: [
        ...shortChunks,
        { id: 'c3', docId: 'd1', chunkIndex: 2, pageNumber: 3, headingPath: '第 3 页', content: 'A'.repeat(600) }
      ],
      retrievedChunks: [shortChunks[1]],
      outlineMd: '论文概要',
      currentPage: 2,
      includeFullText: true,
      maxFullTextChars: 300
    })
    assert.equal(longCtx.mode, 'degraded')
    const longJoined = longCtx.sections.join('\n')
    assert.ok(longJoined.includes('【当前阅读周边正文】') && longJoined.includes('【本地全文检索召回的相关原文】'))

    const fallbackMessages = buildTutorMessages({
      docTitle: 'Paper',
      outlineMd: null,
      toc,
      allChunks: shortChunks,
      currentPage: 1,
      includeFullText: false,
      retrievedChunks: [],
      history: [],
      userQuestion: '这篇论文讲什么'
    })
    assert.ok(fallbackMessages[0].content.includes('【文档节选参考】') && fallbackMessages[0].content.includes('Attention is all you need.'))
  } finally {
    await server.close()
  }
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

    // Orphan capture cleanup & doc-assets deletion on deleteNote / clearChatMessages / deleteDocument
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
    library.addChatMessage({ docId: 'doc-md-1', role: 'user', content: 'q', imagePath: 'captures/shared.png' })

    assert.equal(library.cleanupOrphanCaptures(0), 1)
    assert.equal(fs.existsSync(orphanCap), false)
    assert.equal(fs.existsSync(noteOnlyCap), true)
    assert.equal(fs.existsSync(sharedCap), true)

    library.deleteNote(noteA.id)
    assert.equal(fs.existsSync(noteOnlyCap), false)

    library.deleteNote(noteB.id)
    assert.equal(fs.existsSync(sharedCap), true, 'Shared capture still referenced by chat must remain')

    library.clearChatMessages('doc-md-1')
    assert.equal(fs.existsSync(sharedCap), false, 'Capture unreferenced after clearing chat must be removed')

    library.deleteDocument('doc-md-1')
    assert.equal(fs.existsSync(path.join(filesDir, 'doc-md-1-assets')), false, 'Bundled md assets dir must be cleaned up')
  } finally {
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
    const { buildDocumentContextForTutor, getFormattedFullTextLength } = await server.ssrLoadModule(
      '/src/renderer/src/engine/prompts.ts'
    )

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
    const formattedLen = getFormattedFullTextLength(boundaryChunks)
    const ctx = buildDocumentContextForTutor({
      allChunks: boundaryChunks,
      retrievedChunks: [],
      outlineMd: null,
      includeFullText: true,
      maxFullTextChars: formattedLen
    })
    assert.equal(ctx.totalChars, formattedLen)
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
  assert.ok(pdfSrc.includes('getDocChunks(docId)') && pdfSrc.includes('onParsed(toc, null, total)'), '#37 PDF chunks reused without wiping FTS5')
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
    rightSrc.includes('handleClearChatClick') &&
      rightSrc.includes('sendingRef') &&
      rightSrc.includes('streamingTextRef') &&
      rightSrc.includes('getFormattedFullTextLength'),
    '#36/#38 RightDrawer abort-on-clear, preserve-on-stop, send lock, and unified full-text length'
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
  assert.match(globalCss, /\.settings-tab-btn\s*\{[^}]*font-size:\s*14px/)
  assert.match(globalCss, /\.settings-modal\s+\.form-input[\s\S]*?font-size:\s*14px/)
  assert.match(globalCss, /\.form-label\s*\{[^}]*font-size:\s*13\.5px/)
  assert.match(globalCss, /\.preset-chip\s*\{[^}]*font-size:\s*13px/)
  assert.match(globalCss, /\.font-tile-name\s*\{[^}]*font-size:\s*12\.5px/)
  assert.match(globalCss, /\.paper-swatch\s*\{[^}]*font-size:\s*12\.5px/)
})
