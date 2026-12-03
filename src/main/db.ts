import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AddChatMessageInput,
  ChatMessage,
  CreateNoteInput,
  DocChunk,
  DocChunkInput,
  DocFormat,
  DocumentAnchor,
  DocumentRecord,
  HighlightColor,
  NoteMarkStyle,
  NoteRecord,
  SearchSource,
  ReadingDay,
  UpdateNoteInput
} from '../shared/types'

interface RawDocRow {
  id: string
  title: string
  format: string
  file_path: string
  file_hash: string
  outline_md: string | null
  last_scroll_pos: number
  last_pdf_page: number
  reading_percent: number | null
  is_favorite: number
  cover_id: string | null
  last_opened_at: number | null
  created_at: number
  updated_at: number
}

const selectDocuments = `SELECT documents.*, document_covers.id AS cover_id
  FROM documents LEFT JOIN document_covers ON document_covers.doc_id = documents.id`

interface RawChunkRow {
  id: string
  doc_id: string
  chunk_index: number
  page_number: number | null
  heading_path: string | null
  content: string
}

interface RawNoteRow {
  id: string
  doc_id: string
  anchor_json: string | null
  quote_text: string | null
  image_path: string | null
  highlight_color: string | null
  mark_style: string | null
  content_md: string
  created_at: number
  updated_at: number
}

interface RawChatRow {
  id: string
  doc_id: string
  role: string
  content: string
  quote_text: string | null
  image_path: string | null
  sources_json: string | null
  created_at: number
}

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(targetPath)
  const rel = path.relative(resolvedBase, resolvedTarget)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function mapDoc(row: RawDocRow): DocumentRecord {
  return {
    id: row.id,
    title: row.title,
    format: row.format as DocFormat,
    filePath: row.file_path,
    fileHash: row.file_hash,
    outlineMd: row.outline_md,
    lastScrollPos: Number(row.last_scroll_pos ?? 0),
    lastPdfPage: row.last_pdf_page,
    readingPercent: row.reading_percent,
    isFavorite: row.is_favorite === 1,
    coverId: row.cover_id,
    lastOpenedAt:
      row.last_opened_at === null || row.last_opened_at === undefined
        ? null
        : Number(row.last_opened_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  }
}

function mapChunk(row: RawChunkRow): DocChunk {
  return {
    id: row.id,
    docId: row.doc_id,
    chunkIndex: Number(row.chunk_index),
    pageNumber: row.page_number === null ? null : Number(row.page_number),
    headingPath: row.heading_path,
    content: row.content
  }
}

function mapNote(row: RawNoteRow): NoteRecord {
  return {
    id: row.id,
    docId: row.doc_id,
    anchor: safeJsonParse<DocumentAnchor | null>(row.anchor_json, null),
    quoteText: row.quote_text,
    imagePath: row.image_path,
    highlightColor: (row.highlight_color || 'amber') as HighlightColor,
    markStyle: (row.mark_style === 'underline' ? 'underline' : 'highlight') as NoteMarkStyle,
    contentMd: row.content_md,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  }
}

function mapChat(row: RawChatRow): ChatMessage {
  return {
    id: row.id,
    docId: row.doc_id,
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.content,
    quoteText: row.quote_text,
    imagePath: row.image_path,
    sources: safeJsonParse<SearchSource[]>(row.sources_json, []),
    createdAt: Number(row.created_at)
  }
}

/**
 * Local SQLite + FTS5 persistence repository matching DESIGN.md §6.2.
 */
export class LibraryDatabase {
  private db: DatabaseSync
  private rootDir: string

  constructor(dbPath: string, rootDir: string) {
    this.rootDir = rootDir
    this.db = new DatabaseSync(dbPath)
    this.initSchema()
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        format TEXT NOT NULL,
        file_path TEXT,
        file_hash TEXT,
        outline_md TEXT,
        last_scroll_pos REAL DEFAULT 0,
        last_pdf_page INTEGER NOT NULL DEFAULT 1,
        reading_percent INTEGER CHECK (reading_percent BETWEEN 0 AND 100),
        is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
        last_opened_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reading_days (
        day TEXT NOT NULL,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
        PRIMARY KEY (day, doc_id)
      );
      CREATE INDEX IF NOT EXISTS idx_reading_days_doc ON reading_days(doc_id);

      CREATE TABLE IF NOT EXISTS document_covers (
        doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        png BLOB NOT NULL
      );

      CREATE TABLE IF NOT EXISTS doc_chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        page_number INTEGER,
        heading_path TEXT,
        content TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc ON doc_chunks(doc_id, chunk_index);

      CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
        content,
        content='doc_chunks',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;

      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        anchor_json TEXT,
        quote_text TEXT,
        image_path TEXT,
        highlight_color TEXT DEFAULT 'amber',
        mark_style TEXT NOT NULL DEFAULT 'highlight',
        content_md TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_notes_doc ON notes(doc_id, created_at);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        quote_text TEXT,
        image_path TEXT,
        sources_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_doc ON chat_messages(doc_id, created_at);
    `)
    const columns = this.db.prepare('PRAGMA table_info(documents)').all()
    if (!columns.some((column) => column.name === 'last_pdf_page')) {
      this.db.exec('ALTER TABLE documents ADD COLUMN last_pdf_page INTEGER NOT NULL DEFAULT 1')
    }
    if (!columns.some((column) => column.name === 'reading_percent')) {
      this.db.exec('ALTER TABLE documents ADD COLUMN reading_percent INTEGER CHECK (reading_percent BETWEEN 0 AND 100)')
    }
    if (!columns.some((column) => column.name === 'is_favorite')) {
      this.db.exec('ALTER TABLE documents ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1))')
    }
    if (!columns.some((column) => column.name === 'last_opened_at')) {
      this.db.exec('ALTER TABLE documents ADD COLUMN last_opened_at INTEGER')
    }
    const noteColumns = this.db.prepare('PRAGMA table_info(notes)').all()
    if (!noteColumns.some((column) => column.name === 'mark_style')) {
      this.db.exec("ALTER TABLE notes ADD COLUMN mark_style TEXT NOT NULL DEFAULT 'highlight'")
    }
  }

  close(): void {
    this.db.close()
  }

  listDocuments(): DocumentRecord[] {
    const rows = this.db
      .prepare(`${selectDocuments} ORDER BY updated_at DESC, created_at DESC`)
      .all() as unknown as RawDocRow[]
    return rows.map(mapDoc)
  }

  getDocument(docId: string): DocumentRecord | null {
    const row = this.db
      .prepare(`${selectDocuments} WHERE documents.id = ?`)
      .get(docId) as unknown as RawDocRow | undefined
    return row ? mapDoc(row) : null
  }

  findDocumentByHash(fileHash: string): DocumentRecord | null {
    const row = this.db
      .prepare(`${selectDocuments} WHERE file_hash = ? LIMIT 1`)
      .get(fileHash) as unknown as RawDocRow | undefined
    return row ? mapDoc(row) : null
  }

  insertDocument(doc: {
    id: string
    title: string
    format: DocFormat
    filePath: string
    fileHash: string
  }): DocumentRecord {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO documents (id, title, format, file_path, file_hash, outline_md, last_scroll_pos, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?)`
      )
      .run(doc.id, doc.title, doc.format, doc.filePath, doc.fileHash, now, now)
    return this.getDocument(doc.id)!
  }

  touchDocument(docId: string): void {
    this.db.prepare('UPDATE documents SET updated_at = ? WHERE id = ?').run(Date.now(), docId)
  }

  readDocumentCover(docId: string, coverId: string): Uint8Array | null {
    const row = this.db
      .prepare('SELECT png FROM document_covers WHERE doc_id = ? AND id = ?')
      .get(docId, coverId) as { png: Uint8Array } | undefined
    return row?.png ?? null
  }

  setDocumentCover(docId: string, png: Uint8Array): string {
    const coverId = crypto.randomUUID()
    this.db
      .prepare(`INSERT INTO document_covers (doc_id, id, png) VALUES (?, ?, ?)
        ON CONFLICT(doc_id) DO UPDATE SET id = excluded.id, png = excluded.png`)
      .run(docId, coverId, png)
    return coverId
  }

  resetDocumentCover(docId: string): void {
    this.db.prepare('DELETE FROM document_covers WHERE doc_id = ?').run(docId)
  }

  setDocumentFavorite(docId: string, isFavorite: boolean): void {
    this.db.prepare('UPDATE documents SET is_favorite = ? WHERE id = ?').run(Number(isFavorite), docId)
  }

  markDocumentOpened(docId: string): number {
    const now = Date.now()
    this.db.prepare('UPDATE documents SET last_opened_at = ? WHERE id = ?').run(now, docId)
    return now
  }

  recordReadingInterval(docId: string, start: number, end: number): void {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
        end <= start || end - start > 30_000 || end > 8.64e15) return

    const upsert = this.db.prepare(`
      INSERT INTO reading_days (day, doc_id, duration_ms)
      SELECT ?, id, ? FROM documents WHERE id = ?
      ON CONFLICT(day, doc_id) DO UPDATE SET duration_ms = duration_ms + excluded.duration_ms
    `)

    this.db.exec('BEGIN')
    try {
      let cursor = start
      while (cursor < end) {
        const date = new Date(cursor)
        const year = date.getFullYear()
        const month = date.getMonth()
        const day = date.getDate()
        const localDay = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
        date.setHours(24, 0, 0, 0)
        const boundary = date.getTime()
        const sliceEnd = boundary > cursor ? Math.min(end, boundary) : end
        upsert.run(localDay, sliceEnd - cursor, docId)
        cursor = sliceEnd
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  listReadingDays(month: string): ReadingDay[] {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return []
    const rows = this.db.prepare(`
      SELECT day, doc_id AS docId, documents.title, duration_ms AS durationMs
      FROM reading_days JOIN documents ON documents.id = reading_days.doc_id
      WHERE day BETWEEN ? AND ?
      ORDER BY day, duration_ms DESC, documents.title, doc_id
    `).all(`${month}-01`, `${month}-31`) as unknown as ReadingDay[]
    return rows.map((row) => ({ ...row }))
  }

  updateScrollPos(docId: string, scrollPos: number, pdfPage?: number, readingPercent?: number): void {
    this.db
      .prepare(`UPDATE documents SET last_scroll_pos = ?,
        last_pdf_page = COALESCE(?, last_pdf_page),
        reading_percent = COALESCE(?, reading_percent), updated_at = ? WHERE id = ?`)
      .run(scrollPos, pdfPage ?? null, readingPercent ?? null, Date.now(), docId)
  }

  updateOutline(docId: string, outlineMd: string): void {
    this.db
      .prepare('UPDATE documents SET outline_md = ?, updated_at = ? WHERE id = ?')
      .run(outlineMd, Date.now(), docId)
  }

  deleteDocument(docId: string): void {
    const doc = this.getDocument(docId)
    if (!doc) return

    const noteImages = this.db
      .prepare('SELECT image_path FROM notes WHERE doc_id = ? AND image_path IS NOT NULL')
      .all(docId) as Array<{ image_path: string }>
    const chatImages = this.db
      .prepare('SELECT image_path FROM chat_messages WHERE doc_id = ? AND image_path IS NOT NULL')
      .all(docId) as Array<{ image_path: string }>

    this.db.prepare('DELETE FROM documents WHERE id = ?').run(docId)

    // Clean up archived copy & bundled Markdown assets inside MoonBeam/files/
    const filesDir = path.join(this.rootDir, 'files')
    if (doc.filePath) {
      const absFile = path.isAbsolute(doc.filePath)
        ? doc.filePath
        : path.join(this.rootDir, doc.filePath)
      if (isPathInsideDir(absFile, filesDir) && fs.existsSync(absFile)) {
        try {
          fs.unlinkSync(absFile)
        } catch {
          // ignore cleanup failure
        }
      }
    }
    const docAssetsDir = path.join(filesDir, `${docId}-assets`)
    if (isPathInsideDir(docAssetsDir, filesDir) && fs.existsSync(docAssetsDir)) {
      try {
        fs.rmSync(docAssetsDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup failure
      }
    }

    // Clean up unreferenced captures inside MoonBeam/captures/
    this.removeUnreferencedCaptures([...noteImages, ...chatImages].map((r) => r.image_path))
  }

  private removeUnreferencedCaptures(imagePaths: string[]): void {
    const unique = Array.from(new Set(imagePaths.filter(Boolean)))
    if (unique.length === 0) return
    const capturesDir = path.join(this.rootDir, 'captures')
    const checkNoteStmt = this.db.prepare('SELECT 1 FROM notes WHERE image_path = ? LIMIT 1')
    const checkChatStmt = this.db.prepare('SELECT 1 FROM chat_messages WHERE image_path = ? LIMIT 1')

    for (const rel of unique) {
      if (checkNoteStmt.get(rel) || checkChatStmt.get(rel)) continue
      const absCap = path.resolve(this.rootDir, rel)
      if (isPathInsideDir(absCap, capturesDir) && fs.existsSync(absCap)) {
        try {
          fs.unlinkSync(absCap)
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  cleanupOrphanCaptures(minAgeMs = 10 * 60 * 1000): number {
    const capturesDir = path.resolve(this.rootDir, 'captures')
    if (!fs.existsSync(capturesDir)) return 0

    const referenced = new Set<string>()
    const noteRows = this.db
      .prepare('SELECT DISTINCT image_path FROM notes WHERE image_path IS NOT NULL')
      .all() as Array<{ image_path: string }>
    const chatRows = this.db
      .prepare('SELECT DISTINCT image_path FROM chat_messages WHERE image_path IS NOT NULL')
      .all() as Array<{ image_path: string }>
    for (const row of [...noteRows, ...chatRows]) {
      referenced.add(path.resolve(this.rootDir, row.image_path))
    }

    const now = Date.now()
    let removed = 0
    for (const entry of fs.readdirSync(capturesDir)) {
      const abs = path.join(capturesDir, entry)
      if (!isPathInsideDir(abs, capturesDir) || referenced.has(abs)) continue
      try {
        const stat = fs.statSync(abs)
        if (!stat.isFile()) continue
        if (minAgeMs > 0 && now - stat.mtimeMs < minAgeMs) continue
        fs.unlinkSync(abs)
        removed += 1
      } catch {
        // ignore cleanup failure
      }
    }
    return removed
  }

  replaceChunks(docId: string, chunks: DocChunkInput[]): void {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?').run(docId)
      const stmt = this.db.prepare(
        `INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      for (const chunk of chunks) {
        stmt.run(
          crypto.randomUUID(),
          docId,
          chunk.chunkIndex,
          chunk.pageNumber ?? null,
          chunk.headingPath ?? null,
          chunk.content
        )
      }
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  getChunks(docId: string): DocChunk[] {
    const rows = this.db
      .prepare('SELECT * FROM doc_chunks WHERE doc_id = ? ORDER BY chunk_index ASC')
      .all(docId) as unknown as RawChunkRow[]
    return rows.map(mapChunk)
  }

  /**
   * Hybrid local search: uses FTS5 MATCH first, and supplements with CJK-aware
   * keyword/bigram scoring so both English terms and Chinese queries recall accurately.
   */
  searchChunks(docId: string, query: string, limit = 3): DocChunk[] {
    const trimmed = query.trim()
    if (!trimmed) return []

    const results: DocChunk[] = []
    const seen = new Set<string>()

    // 1. FTS5 MATCH using sanitized alphanumeric/CJK tokens
    const tokens = trimmed
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
      .slice(0, 8)

    if (tokens.length > 0) {
      const ftsExpr = tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
      try {
        const rows = this.db
          .prepare(
            `SELECT dc.* FROM doc_chunks_fts fts
             JOIN doc_chunks dc ON dc.rowid = fts.rowid
             WHERE dc.doc_id = ? AND doc_chunks_fts MATCH ?
             ORDER BY bm25(doc_chunks_fts) ASC
             LIMIT ?`
          )
          .all(docId, ftsExpr, limit) as unknown as RawChunkRow[]
        for (const r of rows) {
          seen.add(r.id)
          results.push(mapChunk(r))
        }
      } catch {
        // Fallback smoothly to token/bigram scoring below
      }
    }

    if (results.length >= limit) {
      return results.slice(0, limit)
    }

    // 2. CJK-friendly bigram & keyword overlap fallback
    const allChunks = this.getChunks(docId)
    if (allChunks.length === 0) return results

    const searchTerms = new Set<string>()
    for (const t of tokens) {
      searchTerms.add(t.toLowerCase())
      if (/[\u4e00-\u9fff]/.test(t) && t.length >= 2) {
        for (let i = 0; i < t.length - 1; i++) {
          searchTerms.add(t.slice(i, i + 2))
        }
      }
    }

    if (searchTerms.size === 0) {
      searchTerms.add(trimmed.toLowerCase())
    }

    const scored = allChunks
      .filter((c) => !seen.has(c.id))
      .map((chunk) => {
        const hay = `${chunk.headingPath ?? ''} ${chunk.content}`.toLowerCase()
        let score = 0
        for (const term of searchTerms) {
          if (hay.includes(term)) {
            score += term.length >= 3 ? 3 : 1
          }
        }
        return { chunk, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)

    for (const item of scored) {
      if (results.length >= limit) break
      results.push(item.chunk)
    }

    return results.slice(0, limit)
  }

  listNotes(docId: string): NoteRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM notes WHERE doc_id = ? ORDER BY created_at DESC')
      .all(docId) as unknown as RawNoteRow[]
    return rows.map(mapNote)
  }

  createNote(input: CreateNoteInput): NoteRecord {
    const id = crypto.randomUUID()
    const now = Date.now()
    const markStyle: NoteMarkStyle = input.markStyle === 'underline' ? 'underline' : 'highlight'
    this.db
      .prepare(
        `INSERT INTO notes (id, doc_id, anchor_json, quote_text, image_path, highlight_color, mark_style, content_md, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.docId,
        input.anchor ? JSON.stringify(input.anchor) : null,
        input.quoteText ?? null,
        input.imagePath ?? null,
        input.highlightColor ?? 'amber',
        markStyle,
        input.contentMd,
        now,
        now
      )
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as RawNoteRow
    return mapNote(row)
  }

  updateNote(input: UpdateNoteInput): NoteRecord {
    const existing = this.db
      .prepare('SELECT * FROM notes WHERE id = ?')
      .get(input.id) as unknown as RawNoteRow | undefined
    if (!existing) {
      throw new Error(`Note not found: ${input.id}`)
    }
    const nextContent = input.contentMd !== undefined ? input.contentMd : existing.content_md
    const nextColor = input.highlightColor !== undefined ? input.highlightColor : existing.highlight_color
    const nextMarkStyle: NoteMarkStyle =
      input.markStyle !== undefined
        ? input.markStyle === 'underline'
          ? 'underline'
          : 'highlight'
        : existing.mark_style === 'underline'
          ? 'underline'
          : 'highlight'
    const now = Date.now()
    this.db
      .prepare(
        'UPDATE notes SET content_md = ?, highlight_color = ?, mark_style = ?, updated_at = ? WHERE id = ?'
      )
      .run(nextContent, nextColor, nextMarkStyle, now, input.id)
    const updated = this.db
      .prepare('SELECT * FROM notes WHERE id = ?')
      .get(input.id) as unknown as RawNoteRow
    return mapNote(updated)
  }

  deleteNote(noteId: string): void {
    const existing = this.db
      .prepare('SELECT image_path FROM notes WHERE id = ?')
      .get(noteId) as { image_path: string | null } | undefined
    this.db.prepare('DELETE FROM notes WHERE id = ?').run(noteId)
    if (existing?.image_path) {
      this.removeUnreferencedCaptures([existing.image_path])
    }
  }

  listChatMessages(docId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE doc_id = ? ORDER BY created_at ASC')
      .all(docId) as unknown as RawChatRow[]
    return rows.map(mapChat)
  }

  addChatMessage(input: AddChatMessageInput): ChatMessage {
    const id = crypto.randomUUID()
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO chat_messages (id, doc_id, role, content, quote_text, image_path, sources_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.docId,
        input.role,
        input.content,
        input.quoteText ?? null,
        input.imagePath ?? null,
        input.sources && input.sources.length > 0 ? JSON.stringify(input.sources) : null,
        now
      )
    const row = this.db
      .prepare('SELECT * FROM chat_messages WHERE id = ?')
      .get(id) as unknown as RawChatRow
    return mapChat(row)
  }

  clearChatMessages(docId: string): void {
    const chatImages = this.db
      .prepare('SELECT DISTINCT image_path FROM chat_messages WHERE doc_id = ? AND image_path IS NOT NULL')
      .all(docId) as Array<{ image_path: string }>
    this.db.prepare('DELETE FROM chat_messages WHERE doc_id = ?').run(docId)
    this.removeUnreferencedCaptures(chatImages.map((r) => r.image_path))
  }
}
