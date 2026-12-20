import type { NavEntry, NavPosition } from './sites/siteNavigation'
import type { PageChange, PageInputs } from './sites/snapshot'
import { SiteDatabase } from './sites/siteDb'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ShelfGroup, ShelfGroupMember } from '../shared/types'
import type {
  AddChatMessageInput,
  ChatCheckpoint,
  ChatMessage,
  ChatSession,
  TutorReplay,
  DocumentEvidence,
  LlmUsage,
  CreateNoteInput,
  DocChunk,
  DocChunkInput,
  DocFormat,
  DocSite,
  SitePage,
  SiteDeleteSummary,
  ShelfOwner,
  SiteNavNode,
  SiteTocSummary,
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
  site_id: string | null
  source_removed: number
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

export interface RawChunkRow {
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

interface RawSessionRow {
  id: string
  doc_id: string | null
  site_id: string | null
  document_version: string
  title: string
  updated_at: number
  archived_at: number | null
  summary: string
  through_id: string | null
}

interface RawChatRow {
  session_id: string
  session_site_id?: string | null
  evidence_json: string | null
  usage_json: string | null
  id: string
  doc_id: string | null
  doc_title?: string | null
  role: string
  content: string
  quote_text: string | null
  image_path: string | null
  sources_json: string | null
  created_at: number
}

export function buildCjkBigrams(text: string): string {
  if (!text) return ''
  const segments = text.match(/[\u4e00-\u9fff]+/g)
  if (!segments) return ''
  const bigrams: string[] = []
  for (const seg of segments) {
    if (seg.length < 2) continue
    for (let i = 0; i < seg.length - 1; i++) {
      bigrams.push(seg.slice(i, i + 2))
    }
  }
  return bigrams.join(' ')
}

export function isPathInsideDir(targetPath: string, baseDir: string): boolean {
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
    ...(row.site_id ? { siteId: row.site_id, sourceRemoved: Boolean(row.source_removed) } : {}),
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

export function mapChunk(row: RawChunkRow): DocChunk {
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

function mapSession(row: RawSessionRow): ChatSession {
  return {
    id: row.id,
    docId: row.doc_id ?? null,
    siteId: row.site_id ?? null,
    documentVersion: row.document_version,
    title: row.title,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    checkpoint: { summary: row.summary, throughId: row.through_id }
  }
}

function mapChat(row: RawChatRow): ChatMessage {
  return {
    id: row.id,
    docId: row.doc_id ?? null,
    ...(row.session_site_id ? { docTitle: row.doc_title ?? null } : {}),
    sessionId: row.session_id,
    evidence: safeJsonParse<DocumentEvidence[]>(row.evidence_json, []),
    usage: safeJsonParse<LlmUsage | null>(row.usage_json, null),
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
export function normalizeShelfGroupName(raw: string): string {
  const name = String(raw ?? '').trim()
  if (!name) throw new Error('分组名称不能为空')
  if ([...name].length > 40) throw new Error('分组名称不能超过 40 个字符')
  return name
}

export class LibraryDatabase {
  private db: DatabaseSync
  private rootDir: string
  private readonly dbPath: string
  private closed = false
  private sites: SiteDatabase

  constructor(dbPath: string, rootDir: string) {
    this.rootDir = rootDir
    this.dbPath = dbPath
    const hadExistingDb = dbPath !== ':memory:' && fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0
    this.db = new DatabaseSync(dbPath)
    this.sites = new SiteDatabase(this.db, this.rootDir, (docId, chunks) => this.writeChunks(docId, chunks))
    this.initSchema(hadExistingDb)
  }

  private initSchema(hadExistingDb: boolean): void {
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS doc_sites (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        source_root TEXT NOT NULL UNIQUE,
        revision INTEGER NOT NULL DEFAULT 0,
        display_title TEXT,
        is_favorite INTEGER NOT NULL DEFAULT 0,
        scope_key TEXT,
        lazy_assets INTEGER NOT NULL DEFAULT 0
      );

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
        updated_at INTEGER NOT NULL,
        site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE,
        site_path TEXT,
        nav_order INTEGER,
        site_inputs TEXT,
        source_removed INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS site_nav_nodes (
        site_id TEXT NOT NULL REFERENCES doc_sites(id) ON DELETE CASCADE,
        node_key INTEGER NOT NULL,
        parent_key INTEGER,
        title TEXT,
        doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
        fragment TEXT NOT NULL,
        PRIMARY KEY (site_id, node_key)
      );
      CREATE INDEX IF NOT EXISTS idx_site_nav_children ON site_nav_nodes(site_id, parent_key, node_key);
      CREATE INDEX IF NOT EXISTS idx_site_nav_target ON site_nav_nodes(site_id, doc_id, fragment);

      CREATE TABLE IF NOT EXISTS site_covers (
        site_id TEXT PRIMARY KEY REFERENCES doc_sites(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        png BLOB NOT NULL
      );

      CREATE TABLE IF NOT EXISTS site_assets (
        site_id TEXT NOT NULL REFERENCES doc_sites(id) ON DELETE CASCADE,
        stored TEXT NOT NULL,
        remote_url TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('site', 'origin', 'external')),
        mime TEXT,
        stamp TEXT,
        cached INTEGER NOT NULL DEFAULT 0 CHECK (cached IN (0, 1, 2)),
        PRIMARY KEY (site_id, stored)
      );
      CREATE INDEX IF NOT EXISTS idx_site_assets_pending ON site_assets(site_id, cached);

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
        content TEXT NOT NULL,
        cjk_bigrams TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc ON doc_chunks(doc_id, chunk_index);
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_page ON doc_chunks(doc_id, page_number, chunk_index);

      CREATE TABLE IF NOT EXISTS pdf_index_progress (
        doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        next_page INTEGER NOT NULL,
        total_pages INTEGER
      );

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

      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
        site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE,
        document_version TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        archived_at INTEGER,
        summary TEXT NOT NULL DEFAULT '',
        through_id TEXT,
        CHECK ((doc_id IS NOT NULL) != (site_id IS NOT NULL))
      );

      CREATE TABLE IF NOT EXISTS tutor_replays (
        session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
        payload TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        session_id TEXT REFERENCES chat_sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        quote_text TEXT,
        image_path TEXT,
        sources_json TEXT,
        evidence_json TEXT,
        usage_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shelf_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shelf_group_items (
        group_id TEXT NOT NULL REFERENCES shelf_groups(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        item_owner TEXT NOT NULL DEFAULT 'document' CHECK (item_owner IN ('document', 'site')),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, item_id, item_owner)
      );
      CREATE TABLE IF NOT EXISTS shelf_group_covers (
        group_id TEXT PRIMARY KEY REFERENCES shelf_groups(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        png BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shelf_groups_order ON shelf_groups(sort_order, created_at);
      CREATE INDEX IF NOT EXISTS idx_shelf_group_items_item ON shelf_group_items(item_owner, item_id);
    `)

    const createFtsAndIndexes = () => {
      this.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_site_path ON documents(site_id, site_path);
        CREATE INDEX IF NOT EXISTS idx_site_order ON documents(site_id, nav_order) WHERE NOT source_removed;
        CREATE INDEX IF NOT EXISTS idx_chat_sessions_doc ON chat_sessions(doc_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_chat_sessions_site ON chat_sessions(site_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_chat_doc ON chat_messages(doc_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages(session_id, created_at);
        CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
          heading_path, content, cjk_bigrams, content='doc_chunks', content_rowid='rowid'
        );
        CREATE TRIGGER IF NOT EXISTS doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
          INSERT INTO doc_chunks_fts(rowid, heading_path, content, cjk_bigrams)
          VALUES (new.rowid, new.heading_path, new.content, new.cjk_bigrams);
        END;
        CREATE TRIGGER IF NOT EXISTS doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
          INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, heading_path, content, cjk_bigrams)
          VALUES ('delete', old.rowid, old.heading_path, old.content, old.cjk_bigrams);
        END;
        CREATE TRIGGER IF NOT EXISTS doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
          INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, heading_path, content, cjk_bigrams)
          VALUES ('delete', old.rowid, old.heading_path, old.content, old.cjk_bigrams);
          INSERT INTO doc_chunks_fts(rowid, heading_path, content, cjk_bigrams)
          VALUES (new.rowid, new.heading_path, new.content, new.cjk_bigrams);
        END;
      `)
    }

    if (!hadExistingDb) {
      createFtsAndIndexes()
      this.db.exec('PRAGMA user_version = 2')
      return
    }

    const schemaVersion = Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (schemaVersion >= 1) {
      createFtsAndIndexes()
      if (schemaVersion < 2) this.db.exec('PRAGMA user_version = 2')
      return
    }

    // One-step migration from legacy origin/dev databases (user_version = 0) to v2.
    const addCol = (table: string, name: string, def: string) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
      if (!cols.some((c) => c.name === name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`)
    }
    addCol('documents', 'last_pdf_page', 'INTEGER NOT NULL DEFAULT 1')
    addCol('documents', 'reading_percent', 'INTEGER CHECK (reading_percent BETWEEN 0 AND 100)')
    addCol('documents', 'is_favorite', 'INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1))')
    addCol('documents', 'last_opened_at', 'INTEGER')
    addCol('documents', 'site_id', 'TEXT REFERENCES doc_sites(id) ON DELETE CASCADE')
    addCol('documents', 'site_path', 'TEXT')
    addCol('documents', 'nav_order', 'INTEGER')
    addCol('documents', 'site_inputs', 'TEXT')
    addCol('documents', 'source_removed', 'INTEGER NOT NULL DEFAULT 0')
    addCol('notes', 'mark_style', "TEXT NOT NULL DEFAULT 'highlight'")

    this.db.exec('PRAGMA foreign_keys = OFF')
    try {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const chatCols = this.db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>
        if (!chatCols.some((c) => c.name === 'session_id')) {
          this.db.exec(`
            ALTER TABLE chat_messages ADD COLUMN session_id TEXT REFERENCES chat_sessions(id) ON DELETE CASCADE;
            INSERT INTO chat_sessions (id, doc_id, document_version, title, updated_at)
              SELECT 'legacy:' || chat_messages.doc_id, chat_messages.doc_id, COALESCE(documents.file_hash, ''),
                '原有对话', MAX(chat_messages.created_at)
              FROM chat_messages JOIN documents ON documents.id = chat_messages.doc_id
              GROUP BY chat_messages.doc_id;
            UPDATE chat_messages SET session_id = 'legacy:' || doc_id;
          `)
        }
        addCol('chat_messages', 'evidence_json', 'TEXT')
        addCol('chat_messages', 'usage_json', 'TEXT')

        this.db.exec(`
          CREATE TABLE chat_sessions_new (
            id TEXT PRIMARY KEY,
            doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
            site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE,
            document_version TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL,
            archived_at INTEGER,
            summary TEXT NOT NULL DEFAULT '',
            through_id TEXT,
            CHECK ((doc_id IS NOT NULL) != (site_id IS NOT NULL))
          );
          INSERT INTO chat_sessions_new
            (id, doc_id, site_id, document_version, title, updated_at, archived_at, summary, through_id)
            SELECT id, doc_id, NULL, document_version, title, updated_at, archived_at, summary, through_id
            FROM chat_sessions;
          DROP TABLE chat_sessions;
          ALTER TABLE chat_sessions_new RENAME TO chat_sessions;

          CREATE TABLE chat_messages_new (
            id TEXT PRIMARY KEY,
            doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
            session_id TEXT REFERENCES chat_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            quote_text TEXT,
            image_path TEXT,
            sources_json TEXT,
            evidence_json TEXT,
            usage_json TEXT,
            created_at INTEGER NOT NULL
          );
          INSERT INTO chat_messages_new
            (id, doc_id, session_id, role, content, quote_text, image_path, sources_json, evidence_json, usage_json, created_at)
            SELECT id, doc_id, session_id, role, content, quote_text, image_path, sources_json, evidence_json, usage_json, created_at
            FROM chat_messages;
          DROP TABLE chat_messages;
          ALTER TABLE chat_messages_new RENAME TO chat_messages;

          DROP TRIGGER IF EXISTS doc_chunks_ai;
          DROP TRIGGER IF EXISTS doc_chunks_ad;
          DROP TRIGGER IF EXISTS doc_chunks_au;
          DROP TABLE IF EXISTS doc_chunks_fts;
        `)

        addCol('doc_chunks', 'cjk_bigrams', "TEXT NOT NULL DEFAULT ''")
        const existingChunks = this.db.prepare('SELECT id, heading_path, content FROM doc_chunks').all() as Array<{
          id: string
          heading_path: string | null
          content: string
        }>
        const fillBigram = this.db.prepare('UPDATE doc_chunks SET cjk_bigrams = ? WHERE id = ?')
        for (const row of existingChunks) {
          fillBigram.run(buildCjkBigrams(`${row.heading_path ?? ''} ${row.content}`), row.id)
        }

        createFtsAndIndexes()
        this.db.exec("INSERT INTO doc_chunks_fts(doc_chunks_fts) VALUES('rebuild')")

        const fkErrors = this.db.prepare('PRAGMA foreign_key_check').all()
        if (fkErrors.length > 0) {
          throw new Error(`Database foreign key check failed after v1 migration: ${JSON.stringify(fkErrors)}`)
        }
        this.db.exec('PRAGMA user_version = 2')
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON')
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  checkpointAndClose(): void {
    if (this.closed) return
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    this.close()
  }

  reopen(): void {
    if (!this.closed) return
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.sites = new SiteDatabase(this.db, this.rootDir, (docId, chunks) => this.writeChunks(docId, chunks))
    this.closed = false
  }

  getDocumentCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM documents').get() as { c: number }
    return Number(row.c)
  }

  listDocuments(): DocumentRecord[] {
    const rows = this.db
      .prepare(`${selectDocuments} WHERE site_id IS NULL ORDER BY updated_at DESC, created_at DESC`)
      .all() as unknown as RawDocRow[]
    return rows.map(mapDoc)
  }

  getDocument(docId: string): DocumentRecord | null {
    const row = this.db
      .prepare(`${selectDocuments} WHERE documents.id = ? AND (site_id IS NULL OR file_path IS NOT NULL)`)
      .get(docId) as unknown as RawDocRow | undefined
    return row ? mapDoc(row) : null
  }

  findDocumentByHash(fileHash: string): DocumentRecord | null {
    const row = this.db
      .prepare(`${selectDocuments} WHERE site_id IS NULL AND file_hash = ? LIMIT 1`)
      .get(fileHash) as unknown as RawDocRow | undefined
    return row ? mapDoc(row) : null
  }

  listDocSites(siteId?: string): DocSite[] { return this.sites.listDocSites(siteId) }
  getDocSite(siteId: string): DocSite | null { return this.sites.getDocSite(siteId) }
  listSitePages(siteId: string): SitePage[] { return this.sites.listSitePages(siteId) }
  siteNavChildren(siteId: string, parent: number | null): SiteNavNode[] { return this.sites.siteNavChildren(siteId, parent) }
  siteNavTrail(siteId: string, docId: string, fragment: string): number[] { return this.sites.siteNavTrail(siteId, docId, fragment) }
  getSiteBreadcrumb(siteId: string, docId: string): string[] { return this.sites.getSiteBreadcrumb(siteId, docId) }
  siteNavEntries(siteId: string): NavEntry[] { return this.sites.siteNavEntries(siteId) }
  siteNeighbors(id: string) { return this.sites.siteNeighbors(id) }
  setInitialNavigation(siteId: string, positions: NavPosition[], entries?: NavEntry[]) { return this.sites.setInitialNavigation(siteId, positions, entries) }
  siteSnapshot(siteId: string) { return this.sites.siteSnapshot(siteId) }
  publishSiteDelta(siteId: string, revision: number, title: string, changes: PageChange[], missing: string[], loadChunks: (docId: string) => DocChunkInput[], checkCancel: () => void, nav: NavPosition[], entries?: NavEntry[]): void {
    return this.sites.publishSiteDelta(siteId, revision, title, changes, missing, loadChunks, checkCancel, nav, entries)
  }
  beginSite(root: string, title: string, profile: string, pages: { path: string; title: string }[], entries: NavEntry[], scope: string | null = null, pageId?: (siteId: string, path: string) => string, lazyAssets = false): string {
    return this.sites.beginSite(root, title, profile, pages, entries, scope, pageId, lazyAssets)
  }
  discardPendingSitePage(siteId: string, docId: string) { return this.sites.discardPendingSitePage(siteId, docId) }
  publishInitialPage(docId: string, filePath: string, fileHash: string, chunks: DocChunkInput[], title: string, inputs: PageInputs): void {
    return this.sites.publishInitialPage(docId, filePath, fileHash, chunks, title, inputs)
  }
  siteExists(siteId: string): boolean { return this.sites.siteExists(siteId) }
  isSiteLazyAssets(siteId: string): boolean { return this.sites.isSiteLazyAssets(siteId) }
  registerSiteAssets(siteId: string, assets: Array<{ stored: string; remoteUrl: string; kind: 'site' | 'origin' | 'external' }>): void { return this.sites.registerSiteAssets(siteId, assets) }
  getSiteAsset(siteId: string, stored: string) { return this.sites.getSiteAsset(siteId, stored) }
  listPendingSiteAssets(siteId: string) { return this.sites.listPendingSiteAssets(siteId) }
  markSiteAssetCached(siteId: string, stored: string, mime: string, stamp: string): boolean { return this.sites.markSiteAssetCached(siteId, stored, mime, stamp) }
  markSiteAssetUnavailable(siteId: string, stored: string): boolean { return this.sites.markSiteAssetUnavailable(siteId, stored) }
  pruneSiteAssets(siteId: string, liveStored: ReadonlySet<string>): void { return this.sites.pruneSiteAssets(siteId, liveStored) }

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

  private coverTable(owner: ShelfOwner) {
    return owner === 'site' ? ['site_covers', 'site_id'] : ['document_covers', 'doc_id']
  }

  readDocumentCover(id: string, coverId: string, owner: ShelfOwner = 'document'): Uint8Array | null {
    const [table, key] = this.coverTable(owner)
    const row = this.db.prepare(`SELECT png FROM ${table} WHERE ${key} = ? AND id = ?`)
      .get(id, coverId) as { png: Uint8Array } | undefined
    return row?.png ?? null
  }

  setDocumentCover(id: string, png: Uint8Array, owner: ShelfOwner = 'document'): string {
    const [table, key] = this.coverTable(owner)
    const coverId = crypto.randomUUID()
    this.db.prepare(`INSERT INTO ${table} (${key}, id, png) VALUES (?, ?, ?)
      ON CONFLICT(${key}) DO UPDATE SET id = excluded.id, png = excluded.png`).run(id, coverId, png)
    return coverId
  }

  resetDocumentCover(id: string, owner: ShelfOwner = 'document'): void {
    const [table, key] = this.coverTable(owner)
    this.db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).run(id)
  }

  setDocumentFavorite(id: string, isFavorite: boolean, owner: ShelfOwner = 'document'): void {
    this.db.prepare(`UPDATE ${owner === 'site' ? 'doc_sites' : 'documents'} SET is_favorite = ? WHERE id = ?`).run(Number(isFavorite), id)
  }

  renameDocument(id: string, rawTitle: string, owner: ShelfOwner = 'document'): string {
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : ''
    if (!title) throw new Error('标题不能为空。')
    const target = owner === 'site' ? 'doc_sites SET display_title' : 'documents SET title'
    if (!this.db.prepare(`UPDATE ${target} = ? WHERE id = ?`).run(title, id).changes) throw new Error('找不到文档。')
    return title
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

  getSiteDeleteSummary(id: string): SiteDeleteSummary { return this.sites.getSiteDeleteSummary(id) }
  deleteSiteRecords(id: string) { return this.sites.deleteSiteRecords(id) }
  deleteSite(id: string): void { return this.sites.deleteSite(id) }

  listShelfGroups(): ShelfGroup[] {
    const groups = this.db
      .prepare(`SELECT shelf_groups.id, shelf_groups.name, shelf_groups.sort_order, shelf_groups.created_at, shelf_groups.updated_at,
          shelf_group_covers.id AS cover_id
        FROM shelf_groups LEFT JOIN shelf_group_covers ON shelf_group_covers.group_id = shelf_groups.id
        ORDER BY shelf_groups.sort_order ASC, shelf_groups.created_at ASC`)
      .all() as Array<{ id: string; name: string; sort_order: number; created_at: number; updated_at: number; cover_id: string | null }>
    const members = this.db
      .prepare(`SELECT group_id, item_id, item_owner FROM shelf_group_items
        WHERE (item_owner = 'document' AND EXISTS (SELECT 1 FROM documents d WHERE d.id = shelf_group_items.item_id AND d.site_id IS NULL))
           OR (item_owner = 'site' AND EXISTS (SELECT 1 FROM doc_sites s WHERE s.id = shelf_group_items.item_id))
        ORDER BY added_at ASC`)
      .all() as Array<{ group_id: string; item_id: string; item_owner: ShelfOwner }>
    const itemsByGroup = new Map<string, ShelfGroupMember[]>()
    for (const member of members) {
      const list = itemsByGroup.get(member.group_id) ?? []
      list.push({ id: member.item_id, owner: member.item_owner })
      itemsByGroup.set(member.group_id, list)
    }
    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      sortOrder: Number(group.sort_order),
      createdAt: Number(group.created_at),
      updatedAt: Number(group.updated_at),
      coverId: group.cover_id ?? null,
      items: itemsByGroup.get(group.id) ?? []
    }))
  }

  readShelfGroupCover(groupId: string, coverId: string): Uint8Array | null {
    const row = this.db.prepare('SELECT png FROM shelf_group_covers WHERE group_id = ? AND id = ?')
      .get(groupId, coverId) as { png: Uint8Array } | undefined
    return row?.png ?? null
  }

  setShelfGroupCover(groupId: string, png: Uint8Array): string {
    this.requireShelfGroup(groupId)
    const coverId = crypto.randomUUID()
    this.db.prepare('INSERT OR REPLACE INTO shelf_group_covers (group_id, id, png) VALUES (?, ?, ?)').run(groupId, coverId, png)
    return coverId
  }

  resetShelfGroupCover(groupId: string): void {
    this.db.prepare('DELETE FROM shelf_group_covers WHERE group_id = ?').run(groupId)
  }

  private requireShelfGroup(groupId: string): ShelfGroup {
    const group = this.listShelfGroups().find((candidate) => candidate.id === groupId)
    if (!group) throw new Error('分组不存在')
    return group
  }

  private assertUniqueShelfGroupName(name: string, excludeId?: string): void {
    const key = name.toLowerCase()
    const rows = this.db.prepare('SELECT id, name FROM shelf_groups').all() as Array<{ id: string; name: string }>
    if (rows.some((row) => row.id !== excludeId && row.name.toLowerCase() === key)) {
      throw new Error('已存在同名分组')
    }
  }

  createShelfGroup(rawName: string): ShelfGroup {
    const name = normalizeShelfGroupName(rawName)
    this.assertUniqueShelfGroupName(name)
    const id = crypto.randomUUID()
    const now = Date.now()
    this.db
      .prepare(`INSERT INTO shelf_groups (id, name, sort_order, created_at, updated_at)
        VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM shelf_groups), ?, ?)`)
      .run(id, name, now, now)
    return this.requireShelfGroup(id)
  }

  renameShelfGroup(groupId: string, rawName: string): ShelfGroup {
    this.requireShelfGroup(groupId)
    const name = normalizeShelfGroupName(rawName)
    this.assertUniqueShelfGroupName(name, groupId)
    this.db.prepare('UPDATE shelf_groups SET name = ?, updated_at = ? WHERE id = ?').run(name, Date.now(), groupId)
    return this.requireShelfGroup(groupId)
  }

  deleteShelfGroup(groupId: string): void {
    this.db.prepare('DELETE FROM shelf_groups WHERE id = ?').run(groupId)
  }

  reorderShelfGroups(groupIds: string[]): ShelfGroup[] {
    const existing = this.listShelfGroups().map((group) => group.id)
    const ordered = [...new Set(groupIds)].filter((id) => existing.includes(id))
    const finalOrder = [...ordered, ...existing.filter((id) => !ordered.includes(id))]
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const update = this.db.prepare('UPDATE shelf_groups SET sort_order = ? WHERE id = ?')
      finalOrder.forEach((id, index) => update.run(index, id))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.listShelfGroups()
  }

  setItemShelfGroups(itemId: string, groupIds: string[], owner: ShelfOwner = 'document'): ShelfGroup[] {
    const itemExists = owner === 'site'
      ? this.db.prepare('SELECT 1 FROM doc_sites WHERE id = ?').get(itemId)
      : this.db.prepare('SELECT 1 FROM documents WHERE id = ? AND site_id IS NULL').get(itemId)
    if (!itemExists) throw new Error('目标项目不存在')
    const validGroupIds = new Set(this.listShelfGroups().map((group) => group.id))
    const targetIds = [...new Set(groupIds)].filter((id) => validGroupIds.has(id))
    const now = Date.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM shelf_group_items WHERE item_owner = ? AND item_id = ?').run(owner, itemId)
      const insert = this.db.prepare('INSERT INTO shelf_group_items (group_id, item_id, item_owner, added_at) VALUES (?, ?, ?, ?)')
      for (const groupId of targetIds) insert.run(groupId, itemId, owner, now)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.listShelfGroups()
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

    this.db.prepare('DELETE FROM shelf_group_items WHERE item_owner = ? AND item_id = ?').run('document', docId)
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
      this.writeChunks(docId, chunks)
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  private writeChunks(docId: string, chunks: DocChunkInput[]): void {
    this.db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?').run(docId)
    const stmt = this.db.prepare(
      `INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content, cjk_bigrams)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    for (const chunk of chunks) {
      stmt.run(
        crypto.randomUUID(),
        docId,
        chunk.chunkIndex,
        chunk.pageNumber ?? null,
        chunk.headingPath ?? null,
        chunk.content,
        buildCjkBigrams(`${chunk.headingPath ?? ''} ${chunk.content}`)
      )
    }
  }

  getPdfIndexNextPage(docId: string): number {
    const row = this.db.prepare('SELECT next_page FROM pdf_index_progress WHERE doc_id = ?').get(docId)
    return Number(row?.next_page ?? 1)
  }

  appendPdfIndexBatch(docId: string, firstPage: number, pages: string[], totalPages?: number): boolean {
    if (!Number.isSafeInteger(firstPage) || firstPage < 1 || !Array.isArray(pages) || pages.length < 1
      || pages.length > 8 || pages.some((text) => typeof text !== 'string' || text.length > 256_000)
      || (totalPages !== undefined && (!Number.isSafeInteger(totalPages) || firstPage + pages.length - 1 > totalPages))) return false
    const doc = this.db.prepare("SELECT 1 FROM documents WHERE id = ? AND format = 'pdf'").get(docId)
    if (!doc || this.getPdfIndexNextPage(docId) !== firstPage) return false
    this.db.exec('BEGIN')
    try {
      if (firstPage === 1) this.db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?').run(docId)
      const last = this.db.prepare('SELECT MAX(chunk_index) AS idx FROM doc_chunks WHERE doc_id = ?').get(docId)
      let chunkIndex = Number(last?.idx ?? -1) + 1
      const insert = this.db.prepare(`INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content, cjk_bigrams)
        VALUES (?, ?, ?, ?, NULL, ?, ?)`)
      for (const [offset, text] of pages.entries()) {
        // Keep chunks small enough for retrieval while indexing the whole page.
        for (let start = 0; start < text.length;) {
          let end = Math.min(start + 1800, text.length)
          if (end < text.length) {
            const boundary = text.lastIndexOf(' ', end)
            if (boundary > start + 1200) end = boundary + 1
            if (/[\uD800-\uDBFF]/.test(text[end - 1])) end++
          }
          const content = text.slice(start, end).trim()
          if (content) insert.run(crypto.randomUUID(), docId, chunkIndex++, firstPage + offset, content, buildCjkBigrams(content))
          start = end
        }
      }
      this.db.prepare(`INSERT INTO pdf_index_progress (doc_id, next_page, total_pages) VALUES (?, ?, ?)
        ON CONFLICT(doc_id) DO UPDATE SET next_page = excluded.next_page,
          total_pages = COALESCE(excluded.total_pages, pdf_index_progress.total_pages)`)
        .run(docId, firstPage + pages.length, totalPages ?? null)
      this.db.exec('COMMIT')
      return true
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getTutorChunks(docId: string, requestFullText: boolean, maxBytes: number): { chunks: DocChunk[]; allowFullText: boolean } {
    const progress = this.db.prepare('SELECT next_page, total_pages FROM pdf_index_progress WHERE doc_id = ?').get(docId)
    const complete = !progress || (progress.total_pages != null && Number(progress.next_page) > Number(progress.total_pages))
    const large = this.db.prepare('SELECT 1 FROM doc_chunks WHERE doc_id = ? LIMIT 1 OFFSET 240').get(docId)
    if (requestFullText && complete && !large) {
      const size = this.db.prepare(`SELECT COALESCE(sum(length(CAST(content AS BLOB)) +
        COALESCE(length(CAST(heading_path AS BLOB)), 0) + 48), 0) AS bytes FROM doc_chunks WHERE doc_id = ?`).get(docId)
      if (Number(size?.bytes) <= maxBytes) return { chunks: this.getChunks(docId), allowFullText: true }
    }
    const bounds = this.db.prepare('SELECT MIN(chunk_index) AS first, MAX(chunk_index) AS last FROM doc_chunks WHERE doc_id = ?').get(docId)
    if (bounds?.first == null) return { chunks: [], allowFullText: false }
    const first = Number(bounds.first)
    const last = Number(bounds.last)
    const query = this.db.prepare(`SELECT id, doc_id, chunk_index, page_number, heading_path, substr(content, 1, 1800) AS content
      FROM doc_chunks WHERE doc_id = ? AND chunk_index >= ? ORDER BY chunk_index LIMIT 1`)
    const rows = new Map<number, DocChunk>()
    for (let i = 0; i < 14; i++) {
      const row = query.get(docId, Math.round(first + (last - first) * i / 13)) as unknown as RawChunkRow
      if (row) rows.set(row.chunk_index, mapChunk(row))
    }
    return { chunks: [...rows.values()], allowFullText: false }
  }

  getPageChunks(docId: string, page: number, limit = 4): DocChunk[] {
    if (!Number.isSafeInteger(page) || page < 1) return []
    const query = this.db.prepare(`SELECT id, doc_id, chunk_index, page_number, heading_path, substr(content, 1, 2400) AS content
      FROM doc_chunks WHERE doc_id = ? AND page_number = ? ORDER BY chunk_index LIMIT ?`)
    return [page, page - 1, page + 1].flatMap((number) =>
      (query.all(docId, number, Math.max(1, Math.min(8, limit))) as unknown as RawChunkRow[]).map(mapChunk)).slice(0, limit)
  }

  getNeighborChunks(docId: string, indices: number[]): DocChunk[] {
    const query = this.db.prepare(`SELECT id, doc_id, chunk_index, page_number, heading_path, substr(content, 1, 2400) AS content
      FROM doc_chunks WHERE doc_id = ? AND chunk_index = ? LIMIT 1`)
    return [...new Set(indices)].slice(0, 12).flatMap((index) => {
      const row = query.get(docId, index) as unknown as RawChunkRow | undefined
      return row ? [mapChunk(row)] : []
    })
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
    limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(20, limit)) : 3
    const trimmed = query.trim().slice(0, 240)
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
            `SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
                    substr(dc.content, 1, 2400) AS content FROM doc_chunks_fts fts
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

    // SQLite computes the bounded fallback result instead of loading every page into JS.
    // Strip conversational filler in Chinese questions so domain terms at the end of a sentence are kept.
    const cjkStopRe =
      /(?:请帮我|帮我|请问|能否|可以|能不能|详细|简单|简要|总结一下|解释一下|介绍一下|分析一下|说明一下|讲一下|说说|这篇文章|这篇论文|本文|文中|文档|这本书|书中|一下|关于|有关|是什么|为什么|怎么|如何|哪些|什么|[的了呢吗吧啊呀和中在里上与及或])+/g
    const terms = [...new Set(tokens.flatMap((token) => {
      const lower = token.toLowerCase()
      if (!/[\u4e00-\u9fff]/.test(lower)) return [lower]
      const cleaned = lower.split(cjkStopRe).map((s) => s.trim()).filter((s) => s.length >= 2)
      const parts = cleaned.length > 0 ? cleaned : [lower]
      return parts.flatMap((seg) => {
        const count = seg.length - 1
        const bigrams = count <= 16
          ? Array.from({ length: count }, (_, i) => seg.slice(i, i + 2))
          : Array.from({ length: 16 }, (_, i) => {
              const idx = Math.round(i * (count - 1) / 15)
              return seg.slice(idx, idx + 2)
            })
        return seg.length >= 3 ? [seg, ...bigrams] : bigrams
      })
    }))].slice(0, 28)
    if (!terms.length) return results
    const score = terms.map((t) =>
      `CASE WHEN instr(lower(coalesce(heading_path, '') || ' ' || content), ?) > 0 THEN ${t.length >= 3 ? 2 : 1} ELSE 0 END`
    ).join(' + ')
    const excluded = seen.size ? `AND id NOT IN (${[...seen].map(() => '?').join(', ')})` : ''
    const rows = this.db.prepare(`SELECT id, doc_id, chunk_index, page_number, heading_path,
      substr(content, 1, 2400) AS content, (${score}) AS score
      FROM doc_chunks WHERE doc_id = ? ${excluded}
      ORDER BY score DESC, chunk_index LIMIT ?`).all(...terms, docId, ...seen, limit - results.length) as unknown as RawChunkRow[]
    results.push(...rows.filter((row) => Number((row as RawChunkRow & { score: number }).score) > 0).map(mapChunk))

    return results.slice(0, limit)
  }

  getChunksAround(docId: string, centerIndex: number, radius = 1): DocChunk[] {
    if (!Number.isSafeInteger(centerIndex) || centerIndex < 0) return []
    const safeRadius = Number.isSafeInteger(radius) ? Math.max(0, Math.min(5, radius)) : 1
    const rows = this.db
      .prepare(`SELECT id, doc_id, chunk_index, page_number, heading_path, substr(content, 1, 2400) AS content
        FROM doc_chunks WHERE doc_id = ? AND chunk_index BETWEEN ? AND ? ORDER BY chunk_index ASC`)
      .all(docId, Math.max(0, centerIndex - safeRadius), centerIndex + safeRadius) as unknown as RawChunkRow[]
    return rows.map(mapChunk)
  }

  searchSiteChunks(siteId: string, query: string, limit = 6): Array<DocChunk & { docTitle: string }> { return this.sites.searchSiteChunks(siteId, query, limit) }
  getSiteTocSummary(siteId: string, query?: string): SiteTocSummary { return this.sites.getSiteTocSummary(siteId, query) }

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

  /**
   * Transactionally updates `anchor.pageNumber` for comic notes belonging to `docId`
   * whenever `pageRemap[anchor.pageNumber]` maps to a different 1-based page number.
   */
  remapComicNotePages(docId: string, pageRemap: Record<number, number>): number {
    if (!docId || !pageRemap || Object.keys(pageRemap).length === 0) return 0

    this.db.exec('BEGIN')
    try {
      const rows = this.db
        .prepare('SELECT id, anchor_json FROM notes WHERE doc_id = ? AND anchor_json IS NOT NULL')
        .all(docId) as Array<{ id: string; anchor_json: string }>

      const now = Date.now()
      const updateStmt = this.db.prepare('UPDATE notes SET anchor_json = ?, updated_at = ? WHERE id = ?')
      let updatedCount = 0

      for (const row of rows) {
        let parsed: unknown
        try {
          parsed = JSON.parse(row.anchor_json)
        } catch {
          continue
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        const anchor = parsed as Record<string, unknown>
        if (anchor.kind !== 'comic' || typeof anchor.pageNumber !== 'number') continue
        const nextPage = pageRemap[anchor.pageNumber]
        if (
          typeof nextPage === 'number' &&
          Number.isInteger(nextPage) &&
          nextPage >= 1 &&
          nextPage !== anchor.pageNumber
        ) {
          updateStmt.run(JSON.stringify({ ...anchor, pageNumber: nextPage }), now, row.id)
          updatedCount += 1
        }
      }

      this.db.exec('COMMIT')
      return updatedCount
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  listChatSessions(id: string, owner: ShelfOwner = 'document'): ChatSession[] {
    const col = owner === 'site' ? 'site_id' : 'doc_id'
    const rows = this.db.prepare(`SELECT * FROM chat_sessions WHERE ${col} = ?
      ORDER BY archived_at IS NOT NULL, updated_at DESC, rowid DESC`).all(id) as unknown as RawSessionRow[]
    return rows.map(mapSession)
  }

  getChatSession(sessionId: string): ChatSession | null {
    const row = this.db.prepare('SELECT * FROM chat_sessions WHERE id = ?')
      .get(sessionId) as unknown as RawSessionRow | undefined
    return row ? mapSession(row) : null
  }

  createChatSession(id: string, owner: ShelfOwner = 'document'): ChatSession {
    const sessionId = crypto.randomUUID()
    const now = Date.now()
    if (owner === 'site') {
      if (!this.siteExists(id)) throw new Error('找不到会话对应的文档站。')
      this.db.prepare('INSERT INTO chat_sessions (id, doc_id, site_id, document_version, updated_at) VALUES (?, NULL, ?, ?, ?)')
        .run(sessionId, id, '', now)
      return this.getChatSession(sessionId)!
    }
    const doc = this.getDocument(id)
    if (!doc) throw new Error('找不到会话对应的文档。')
    this.db.prepare('INSERT INTO chat_sessions (id, doc_id, site_id, document_version, updated_at) VALUES (?, ?, NULL, ?, ?)')
      .run(sessionId, id, doc.fileHash, now)
    return this.getChatSession(sessionId)!
  }

  setChatSessionArchived(sessionId: string, archived: boolean): void {
    this.db.prepare('UPDATE chat_sessions SET archived_at = ?, updated_at = ? WHERE id = ?')
      .run(archived ? Date.now() : null, Date.now(), sessionId)
  }

  deleteChatSession(sessionId: string): void {
    const captures = this.db.prepare(`SELECT DISTINCT image_path FROM chat_messages
      WHERE session_id = ? AND image_path IS NOT NULL`).all(sessionId) as Array<{ image_path: string }>
    this.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(sessionId)
    this.removeUnreferencedCaptures(captures.map((r) => r.image_path))
  }

  listChatMessages(sessionId: string): ChatMessage[] {
    const rows = this.db
      .prepare(`SELECT m.*, s.site_id AS session_site_id, d.title AS doc_title
        FROM chat_messages m
        JOIN chat_sessions s ON s.id = m.session_id
        LEFT JOIN documents d ON d.id = m.doc_id
        WHERE m.session_id = ? ORDER BY m.created_at ASC, m.rowid ASC`)
      .all(sessionId) as unknown as RawChatRow[]
    return rows.map(mapChat)
  }

  getTutorReplay(sessionId: string): TutorReplay | null {
    const row = this.db.prepare('SELECT payload FROM tutor_replays WHERE session_id = ?').get(sessionId)
    return safeJsonParse(typeof row?.payload === 'string' ? row.payload : null, null)
  }

  getTutorHistory(sessionId: string): ChatMessage[] {
    const rows = this.db.prepare(`SELECT m.*, s.site_id AS session_site_id, d.title AS doc_title
      FROM chat_messages m
      JOIN chat_sessions s ON s.id = m.session_id
      LEFT JOIN documents d ON d.id = m.doc_id
      WHERE m.session_id = ?
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 40`).all(sessionId) as unknown as RawChatRow[]
    return rows.reverse().map(mapChat)
  }

  addChatMessage(input: AddChatMessageInput, replay?: Omit<TutorReplay, 'throughId'> | null, checkpoint?: ChatCheckpoint): ChatMessage {
    const session = this.getChatSession(input.sessionId)
    if (!session || session.archivedAt != null) throw new Error('会话已归档或删除。')
    const id = crypto.randomUUID()
    const now = Date.now()
    const targetDocId = input.docId !== undefined ? input.docId : session.docId
    const title = input.role === 'user' ? Array.from(input.content.replace(/\s+/g, ' ')).slice(0, 32).join('') : ''
    this.db.exec('BEGIN')
    try {
      this.db.prepare(`INSERT INTO chat_messages
        (id, doc_id, session_id, role, content, quote_text, image_path, sources_json, evidence_json, usage_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, targetDocId, session.id, input.role, input.content, input.quoteText ?? null, input.imagePath ?? null,
        input.sources?.length ? JSON.stringify(input.sources) : null,
        input.evidence?.length ? JSON.stringify(input.evidence) : null,
        input.usage ? JSON.stringify(input.usage) : null,
        now
      )
      this.db.prepare("UPDATE chat_sessions SET updated_at = ?, title = COALESCE(NULLIF(title, ''), ?) WHERE id = ?")
        .run(now, title, session.id)
      if (checkpoint) this.saveChatCheckpoint(session.id, checkpoint)
      if (replay) {
        this.db.prepare(`INSERT INTO tutor_replays (session_id, payload) VALUES (?, ?)
          ON CONFLICT(session_id) DO UPDATE SET payload = excluded.payload`)
          .run(session.id, JSON.stringify({ ...replay, throughId: id }))
      } else if (replay === null) {
        this.db.prepare('DELETE FROM tutor_replays WHERE session_id = ?').run(session.id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    const row = this.db.prepare(`SELECT m.*, s.site_id AS session_site_id, d.title AS doc_title
      FROM chat_messages m
      JOIN chat_sessions s ON s.id = m.session_id
      LEFT JOIN documents d ON d.id = m.doc_id
      WHERE m.id = ?`).get(id) as unknown as RawChatRow
    return mapChat(row)
  }

  saveChatCheckpoint(sessionId: string, checkpoint: ChatCheckpoint): void {
    this.db.prepare('UPDATE chat_sessions SET summary = ?, through_id = ? WHERE id = ? AND archived_at IS NULL')
      .run(checkpoint.summary, checkpoint.throughId, sessionId)
  }
}


export { cleanupSiteFilesAsync } from './sites/siteDb'
