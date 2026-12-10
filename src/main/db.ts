import type { NavEntry, NavPosition } from './sites/siteNavigation'
import type { PageChange, PageInputs, SiteDocState } from './sites/snapshot'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
export class LibraryDatabase {
  private db: DatabaseSync
  private dbPath: string
  private rootDir: string

  constructor(dbPath: string, rootDir: string) {
    this.dbPath = dbPath
    this.rootDir = rootDir
    const hadExistingDb = dbPath !== ':memory:' && fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0
    this.db = new DatabaseSync(dbPath)
    this.initSchema(hadExistingDb)
  }

  private initSchema(hadExistingDb: boolean): void {
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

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
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_page ON doc_chunks(doc_id, page_number, chunk_index);
      CREATE TABLE IF NOT EXISTS pdf_index_progress (
        doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        next_page INTEGER NOT NULL,
        total_pages INTEGER
      );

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

      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        document_version TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        archived_at INTEGER,
        summary TEXT NOT NULL DEFAULT '',
        through_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_chat_sessions_doc ON chat_sessions(doc_id, updated_at);

      CREATE TABLE IF NOT EXISTS tutor_replays (
        session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
        payload TEXT NOT NULL
      );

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
    this.db.exec('BEGIN')
    try {
      const chatColumns = this.db.prepare('PRAGMA table_info(chat_messages)').all()
      if (!chatColumns.some((column) => column.name === 'session_id')) {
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
      if (!chatColumns.some((column) => column.name === 'evidence_json')) {
        this.db.exec('ALTER TABLE chat_messages ADD COLUMN evidence_json TEXT')
      }
      if (!chatColumns.some((column) => column.name === 'usage_json')) {
        this.db.exec('ALTER TABLE chat_messages ADD COLUMN usage_json TEXT')
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 0) {
        this.db.exec(`
          CREATE TABLE doc_sites (id TEXT PRIMARY KEY, title TEXT NOT NULL,
            profile_id TEXT NOT NULL, source_root TEXT NOT NULL UNIQUE);
          ALTER TABLE documents ADD COLUMN site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE;
          ALTER TABLE documents ADD COLUMN site_path TEXT;
          ALTER TABLE documents ADD COLUMN nav_order INTEGER;
          CREATE UNIQUE INDEX idx_site_path ON documents(site_id, site_path);
          PRAGMA user_version = 1;
        `)
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 1) {
        this.db.exec(`
          ALTER TABLE doc_sites ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE documents ADD COLUMN site_inputs TEXT;
          ALTER TABLE documents ADD COLUMN source_removed INTEGER NOT NULL DEFAULT 0;
          PRAGMA user_version = 2;
        `)
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 2) {
        this.db.exec(`CREATE INDEX idx_site_order ON documents(site_id, nav_order) WHERE NOT source_removed;
          PRAGMA user_version = 3;`)
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 3) {
        this.db.exec(`CREATE TABLE site_nav_nodes (
          site_id TEXT NOT NULL REFERENCES doc_sites(id) ON DELETE CASCADE,
          node_key INTEGER NOT NULL, parent_key INTEGER, title TEXT,
          doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE, fragment TEXT NOT NULL,
          PRIMARY KEY(site_id, node_key));
          CREATE INDEX idx_site_nav_children ON site_nav_nodes(site_id, parent_key, node_key);
          CREATE INDEX idx_site_nav_target ON site_nav_nodes(site_id, doc_id, fragment);
          PRAGMA user_version = 4;`)
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 4) {
        this.db.exec(`ALTER TABLE doc_sites ADD COLUMN display_title TEXT;
          ALTER TABLE doc_sites ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0;
          CREATE TABLE site_covers (site_id TEXT PRIMARY KEY REFERENCES doc_sites(id) ON DELETE CASCADE,
            id TEXT NOT NULL, png BLOB NOT NULL);
          PRAGMA user_version = 5;`)
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 5) {
        this.db.exec('ALTER TABLE doc_sites ADD COLUMN scope_key TEXT; PRAGMA user_version = 6;')
      }
      if (this.db.prepare('PRAGMA user_version').get()?.user_version === 6) {
        this.db.exec(`
          ALTER TABLE doc_sites ADD COLUMN lazy_assets INTEGER NOT NULL DEFAULT 0;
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
          PRAGMA user_version = 7;
        `)
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages(session_id, created_at)')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    if (Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0) === 7) {
      if (hadExistingDb && this.dbPath !== ':memory:') {
        const parsed = path.parse(this.dbPath)
        const backupPath = path.join(parsed.dir, `${parsed.name}.backup-v7-${Date.now()}.db`)
        this.db.prepare('VACUUM INTO ?').run(backupPath)
      }
      this.db.exec('PRAGMA foreign_keys = OFF')
      try {
        this.db.exec('BEGIN IMMEDIATE')
        try {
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
            CREATE INDEX idx_chat_sessions_doc ON chat_sessions(doc_id, updated_at);
            CREATE INDEX idx_chat_sessions_site ON chat_sessions(site_id, updated_at);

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
            CREATE INDEX idx_chat_doc ON chat_messages(doc_id, created_at);
            CREATE INDEX idx_chat_session ON chat_messages(session_id, created_at);
          `)

          const chunkCols = this.db.prepare('PRAGMA table_info(doc_chunks)').all() as Array<{ name: string }>
          this.db.exec(`
            DROP TRIGGER IF EXISTS doc_chunks_ai;
            DROP TRIGGER IF EXISTS doc_chunks_ad;
            DROP TRIGGER IF EXISTS doc_chunks_au;
            DROP TABLE IF EXISTS doc_chunks_fts;
          `)
          if (!chunkCols.some((column) => column.name === 'cjk_bigrams')) {
            this.db.exec("ALTER TABLE doc_chunks ADD COLUMN cjk_bigrams TEXT NOT NULL DEFAULT '';")
          }
          const existingChunks = this.db.prepare('SELECT id, heading_path, content FROM doc_chunks').all() as Array<{
            id: string
            heading_path: string | null
            content: string
          }>
          const fillBigram = this.db.prepare('UPDATE doc_chunks SET cjk_bigrams = ? WHERE id = ?')
          for (const row of existingChunks) {
            fillBigram.run(buildCjkBigrams(`${row.heading_path ?? ''} ${row.content}`), row.id)
          }
          this.db.exec(`
            CREATE VIRTUAL TABLE doc_chunks_fts USING fts5(
              heading_path,
              content,
              cjk_bigrams,
              content='doc_chunks',
              content_rowid='rowid'
            );
            CREATE TRIGGER doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
              INSERT INTO doc_chunks_fts(rowid, heading_path, content, cjk_bigrams)
              VALUES (new.rowid, new.heading_path, new.content, new.cjk_bigrams);
            END;
            CREATE TRIGGER doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
              INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, heading_path, content, cjk_bigrams)
              VALUES ('delete', old.rowid, old.heading_path, old.content, old.cjk_bigrams);
            END;
            CREATE TRIGGER doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
              INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, heading_path, content, cjk_bigrams)
              VALUES ('delete', old.rowid, old.heading_path, old.content, old.cjk_bigrams);
              INSERT INTO doc_chunks_fts(rowid, heading_path, content, cjk_bigrams)
              VALUES (new.rowid, new.heading_path, new.content, new.cjk_bigrams);
            END;
            INSERT INTO doc_chunks_fts(doc_chunks_fts) VALUES('rebuild');
          `)

          const fkErrors = this.db.prepare('PRAGMA foreign_key_check').all()
          if (fkErrors.length > 0) {
            throw new Error(`Database foreign key check failed after v8 migration: ${JSON.stringify(fkErrors)}`)
          }
          this.db.exec('PRAGMA user_version = 8')
          this.db.exec('COMMIT')
        } catch (error) {
          this.db.exec('ROLLBACK')
          throw error
        }
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON')
      }
    }
  }

  close(): void {
    this.db.close()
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

  listDocSites(siteId?: string): DocSite[] {
    const rows = this.db.prepare(`SELECT s.id, COALESCE(s.display_title,s.title) AS title, s.revision,
      s.is_favorite AS isFavorite, c.id AS coverId, MIN(d.created_at) AS createdAt,
      COUNT(d.id) AS pageCount, COUNT(d.file_path) AS readyCount, MAX(d.last_opened_at) AS lastOpenedAt,
      COUNT(CASE WHEN d.reading_percent = 100 THEN 1 END) AS readPages,
      (SELECT COUNT(*) FROM site_assets a WHERE a.site_id=s.id AND a.cached = 0) AS pendingAssetCount,
      (SELECT p.id FROM documents p WHERE p.site_id=s.id AND NOT p.source_removed AND p.file_path IS NOT NULL
       ORDER BY p.last_opened_at DESC, (p.site_path='index.html') DESC, p.nav_order, p.id LIMIT 1) AS openPageId,
      (SELECT p.title FROM documents p WHERE p.site_id=s.id AND NOT p.source_removed AND p.file_path IS NOT NULL
       ORDER BY p.last_opened_at DESC, (p.site_path='index.html') DESC, p.nav_order, p.id LIMIT 1) AS openPageTitle
      FROM doc_sites s LEFT JOIN documents d ON d.site_id=s.id AND NOT d.source_removed
      LEFT JOIN site_covers c ON c.site_id=s.id ${siteId === undefined ? '' : 'WHERE s.id=?'}
      GROUP BY s.id ORDER BY title,s.id`).all(...(siteId === undefined ? [] : [siteId]))
    return rows.map(row => ({ ...row, format: 'html', isFavorite: !!row.isFavorite } as DocSite))
  }

  getDocSite(siteId: string): DocSite | null {
    return this.listDocSites(siteId)[0] ?? null
  }

  listSitePages(siteId: string): SitePage[] {
    return this.db.prepare(`SELECT id, site_path AS path, title, file_path IS NOT NULL AS ready
      FROM documents WHERE site_id = ? AND NOT source_removed ORDER BY nav_order`).all(siteId).map(row => ({
        id: String(row.id), path: String(row.path), title: String(row.title), ready: Boolean(row.ready)
      }))
  }

  siteNavChildren(siteId: string, parent: number | null): SiteNavNode[] {
    return this.db.prepare(`SELECT n.node_key AS key, COALESCE(n.title,d.title) AS title, n.doc_id AS docId, n.fragment,
      d.file_path IS NOT NULL AS ready, EXISTS(SELECT 1 FROM site_nav_nodes c WHERE c.site_id=n.site_id AND c.parent_key=n.node_key) AS children
      FROM site_nav_nodes n LEFT JOIN documents d ON d.id=n.doc_id WHERE n.site_id=? AND n.parent_key IS ?
      ORDER BY CASE WHEN n.title IS NULL THEN d.nav_order ELSE n.node_key END`)
      .all(siteId, parent).map(r => ({ key: Number(r.key), title: String(r.title), docId: r.docId as string | null,
        fragment: String(r.fragment), ready: !!r.ready, children: !!r.children }))
  }

  siteNavTrail(siteId: string, docId: string, fragment: string): number[] {
    // Prefer the requested anchor, then the document's page entry. Aliases do not
    // select multiple rows: the reader uses the first unless the user picked one.
    return this.db.prepare(`WITH RECURSIVE target AS (
      SELECT node_key, parent_key FROM site_nav_nodes WHERE site_id=? AND doc_id=? AND fragment IN (?, '')
      ORDER BY (fragment=?) DESC, node_key LIMIT 1), trail(k,p,depth) AS (
      SELECT node_key,parent_key,0 FROM target UNION ALL
      SELECT n.node_key,n.parent_key,t.depth+1 FROM trail t JOIN site_nav_nodes n ON n.site_id=? AND n.node_key=t.p)
      SELECT k FROM trail ORDER BY depth DESC`).all(siteId, docId, fragment, fragment, siteId).map(r => Number(r.k))
  }

  getSiteBreadcrumb(siteId: string, docId: string): string[] {
    const keys = this.siteNavTrail(siteId, docId, '')
    if (!keys.length) return []
    const stmt = this.db.prepare(`SELECT COALESCE(n.title, d.title) AS title
      FROM site_nav_nodes n LEFT JOIN documents d ON d.id = n.doc_id
      WHERE n.site_id = ? AND n.node_key = ?`)
    return keys
      .map((key) => {
        const row = stmt.get(siteId, key) as { title: string | null } | undefined
        return row?.title?.trim() ?? ''
      })
      .filter(Boolean)
  }

  siteNavEntries(siteId: string): NavEntry[] {
    return this.db.prepare(`SELECT n.node_key AS key, n.parent_key AS parent, n.title, d.site_path AS path, n.fragment
      FROM site_nav_nodes n LEFT JOIN documents d ON d.id=n.doc_id WHERE n.site_id=? ORDER BY n.node_key`)
      .all(siteId) as unknown as NavEntry[]
  }

  private replaceSiteNav(siteId: string, entries: NavEntry[], byPath: Map<string, string>) {
    this.db.prepare('DELETE FROM site_nav_nodes WHERE site_id=?').run(siteId)
    const add = this.db.prepare('INSERT INTO site_nav_nodes(site_id,node_key,parent_key,title,doc_id,fragment) VALUES(?,?,?,?,?,?)')
    for (const n of entries) add.run(siteId, n.key, n.parent, n.title, n.path === null ? null : byPath.get(n.path)!, n.fragment)
  }

  siteNeighbors(id: string) {
    const neighbor = (previous: boolean) => this.db.prepare(`SELECT d.id, d.title FROM documents p JOIN documents d ON d.site_id = p.site_id
      WHERE p.id = ? AND NOT p.source_removed AND NOT d.source_removed AND d.file_path IS NOT NULL
      AND d.nav_order ${previous ? '<' : '>'} p.nav_order ORDER BY d.nav_order ${previous ? 'DESC' : 'ASC'} LIMIT 1`).get(id) as { id: string; title: string } | undefined
    return { previous: neighbor(true) ?? null, next: neighbor(false) ?? null }
  }

  private writeNavigation(siteId: string, positions: NavPosition[]) {
    const set = this.db.prepare('UPDATE documents SET nav_order = ? WHERE site_id = ? AND site_path = ?')
    for (const p of positions) set.run(p.order, siteId, p.path)
  }

  setInitialNavigation(siteId: string, positions: NavPosition[], entries?: NavEntry[]) {
    this.db.exec('BEGIN')
    try {
      this.writeNavigation(siteId, positions)
      if (entries) this.replaceSiteNav(siteId, entries, new Map(this.listSitePages(siteId).map(p => [p.path, p.id])))
      this.db.exec('COMMIT')
    }
    catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  siteSnapshot(siteId: string) {
    const site = this.db.prepare('SELECT source_root AS root, profile_id AS profile, scope_key AS scope, title, revision FROM doc_sites WHERE id = ?')
      .get(siteId) as { root: string; profile: string; scope: string | null; title: string; revision: number } | undefined
    if (!site) throw new Error('文档站不存在')
    const pages = this.db.prepare(`SELECT id, site_path AS path, file_path AS filePath, file_hash AS hash, title,
      nav_order AS "order", site_inputs AS inputs, source_removed AS removed FROM documents WHERE site_id = ?`)
      .all(siteId) as unknown as SiteDocState[]
    return { ...site, pages }
  }

  // Load staged blocks a page at a time: a large update must not keep an entire site in JS memory.
  publishSiteDelta(siteId: string, revision: number, title: string, changes: PageChange[], missing: string[], loadChunks: (docId: string) => DocChunkInput[], checkCancel: () => void, nav: NavPosition[], entries?: NavEntry[]): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (!this.db.prepare('UPDATE doc_sites SET title = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(title, siteId, revision).changes) throw new Error('站点版本已变化，请重新同步')
      const now = Date.now()
      const store = this.db.prepare(`INSERT INTO documents
        (id, site_id, site_path, nav_order, title, format, file_path, file_hash, site_inputs, updated_at, created_at)
        VALUES (?, ?, ?, ?, ?, 'html', ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET nav_order = excluded.nav_order, title = excluded.title,
        file_path = COALESCE(excluded.file_path, documents.file_path), file_hash = COALESCE(excluded.file_hash, documents.file_hash),
        site_inputs = excluded.site_inputs, source_removed = 0, updated_at = excluded.updated_at`)
      for (const page of changes) {
        checkCancel()
        store.run(page.id, siteId, page.path, page.order, page.title, page.content?.filePath ?? null,
          page.content?.hash ?? null, JSON.stringify(page.inputs), now, now)
        if (page.content) this.writeChunks(page.id, loadChunks(page.id))
      }
      this.writeNavigation(siteId, nav)
      if (entries) this.replaceSiteNav(siteId, entries, new Map(this.listSitePages(siteId).map(p => [p.path, p.id])))
      // Inspect user data under the publishing write lock, not while enumerating files.
      // Keep page-owned chat sessions too until the site-level chat migration lands.
      const drop = this.db.prepare(`DELETE FROM documents WHERE id = ? AND site_id = ?
        AND NOT EXISTS (SELECT 1 FROM notes WHERE doc_id = documents.id)
        AND NOT EXISTS (SELECT 1 FROM chat_sessions WHERE doc_id = documents.id)`)
      const retain = this.db.prepare('UPDATE documents SET source_removed = 1 WHERE id = ? AND site_id = ?')
      for (const id of missing) if (!drop.run(id, siteId).changes) retain.run(id, siteId)
      checkCancel()
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  // Reserve IDs before extracting any links. A NULL archive path is a pending page.
  // db.ts keeps no runtime imports from sites/ (the test loader cannot resolve them), so
  // a scoped site passes the deterministic page-ID function in.
  beginSite(root: string, title: string, profile: string, pages: { path: string; title: string }[], entries: NavEntry[],
    scope: string | null = null, pageId: (siteId: string, path: string) => string = () => crypto.randomUUID(), lazyAssets = false): string {
    const existing = this.db.prepare('SELECT id, profile_id, scope_key FROM doc_sites WHERE source_root = ?').get(root)
    if (existing) {
      if (existing.profile_id !== profile || existing.scope_key !== scope) throw new Error('文档首页的语言、版本或站点类型已变化')
      return String(existing.id)
    }
    const siteId = crypto.randomUUID()
    const now = Date.now()
    this.db.exec('BEGIN')
    try {
      this.db.prepare('INSERT INTO doc_sites(id, title, profile_id, source_root, scope_key, lazy_assets) VALUES (?, ?, ?, ?, ?, ?)')
        .run(siteId, title, profile, root, scope, lazyAssets ? 1 : 0)
      const reserve = this.db.prepare(`INSERT INTO documents
        (id, site_id, site_path, nav_order, title, format, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'html', ?, ?)`)
      pages.forEach((page, i) => reserve.run(pageId(siteId, page.path), siteId, page.path, i, page.title, now, now))
      this.replaceSiteNav(siteId, entries, new Map(this.listSitePages(siteId).map(p => [p.path, p.id])))
      this.db.exec('COMMIT')
      return siteId
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  discardPendingSitePage(siteId: string, docId: string) {
    this.db.prepare('DELETE FROM documents WHERE site_id = ? AND id = ? AND file_path IS NULL').run(siteId, docId)
  }

  publishInitialPage(docId: string, filePath: string, fileHash: string, chunks: DocChunkInput[], title: string, inputs: PageInputs): void {
    this.db.exec('BEGIN')
    try {
      const updated = this.db.prepare(`UPDATE documents SET file_path = ?, file_hash = ?, title = ?, site_inputs = ?, updated_at = ?
        WHERE id = ? AND site_id IS NOT NULL AND file_path IS NULL`).run(filePath, fileHash, title, JSON.stringify(inputs), Date.now(), docId)
      if (updated.changes !== 1) throw new Error('页面已导入或不存在')
      this.writeChunks(docId, chunks)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  siteExists(siteId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM doc_sites WHERE id = ?').get(siteId))
  }

  isSiteLazyAssets(siteId: string): boolean {
    const row = this.db.prepare('SELECT lazy_assets AS lazy FROM doc_sites WHERE id = ?').get(siteId) as { lazy: number } | undefined
    return Boolean(row?.lazy)
  }

  registerSiteAssets(siteId: string, assets: Array<{ stored: string; remoteUrl: string; kind: 'site' | 'origin' | 'external' }>): void {
    if (!assets.length) return
    const upsert = this.db.prepare(`
      INSERT INTO site_assets (site_id, stored, remote_url, kind)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(site_id, stored) DO UPDATE SET
        remote_url = excluded.remote_url,
        kind = excluded.kind,
        cached = CASE WHEN site_assets.cached = 2 THEN 0 ELSE site_assets.cached END
    `)
    this.db.exec('BEGIN')
    try {
      for (const a of assets) upsert.run(siteId, a.stored, a.remoteUrl, a.kind)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getSiteAsset(siteId: string, stored: string) {
    const row = this.db.prepare(`
      SELECT a.site_id AS siteId, a.stored, a.remote_url AS remoteUrl, a.kind, a.mime, a.stamp, a.cached, s.source_root AS siteRoot
      FROM site_assets a JOIN doc_sites s ON s.id = a.site_id
      WHERE a.site_id = ? AND a.stored = ?
    `).get(siteId, stored) as {
      siteId: string; stored: string; remoteUrl: string; kind: 'site' | 'origin' | 'external';
      mime: string | null; stamp: string | null; cached: number; siteRoot: string
    } | undefined
    return row ?? null
  }

  listPendingSiteAssets(siteId: string) {
    return this.db.prepare(`
      SELECT a.stored, a.remote_url AS remoteUrl, a.kind, s.source_root AS siteRoot
      FROM site_assets a JOIN doc_sites s ON s.id = a.site_id
      WHERE a.site_id = ? AND a.cached = 0
    `).all(siteId) as Array<{ stored: string; remoteUrl: string; kind: 'site' | 'origin' | 'external'; siteRoot: string }>
  }

  markSiteAssetCached(siteId: string, stored: string, mime: string, stamp: string): boolean {
    return this.db.prepare('UPDATE site_assets SET cached = 1, mime = ?, stamp = ? WHERE site_id = ? AND stored = ?')
      .run(mime, stamp, siteId, stored).changes > 0
  }

  markSiteAssetUnavailable(siteId: string, stored: string): boolean {
    return this.db.prepare('UPDATE site_assets SET cached = 2 WHERE site_id = ? AND stored = ?')
      .run(siteId, stored).changes > 0
  }

  pruneSiteAssets(siteId: string, liveStored: ReadonlySet<string>): void {
    const rows = this.db.prepare('SELECT stored FROM site_assets WHERE site_id = ?').all(siteId) as Array<{ stored: string }>
    const drop = this.db.prepare('DELETE FROM site_assets WHERE site_id = ? AND stored = ?')
    this.db.exec('BEGIN')
    try {
      for (const row of rows) {
        if (!liveStored.has(row.stored)) drop.run(siteId, row.stored)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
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

  getSiteDeleteSummary(id: string): SiteDeleteSummary {
    const pages = 'SELECT id FROM documents WHERE site_id = ?'
    return this.db.prepare(`SELECT (SELECT COUNT(file_path) FROM documents WHERE site_id=?) AS pages,
      (SELECT COUNT(*) FROM notes WHERE doc_id IN (${pages})) AS notes,
      (SELECT COUNT(*) FROM chat_sessions WHERE site_id = ? OR doc_id IN (${pages})) AS sessions`)
      .get(id, id, id, id) as unknown as SiteDeleteSummary
  }

  deleteSiteRecords(id: string): { pageFiles: string[]; assetsDir: string | null; captures: string[] } {
    const filesDir = path.join(this.rootDir, 'files')
    const capturesDir = path.join(this.rootDir, 'captures')
    const { pages } = this.siteSnapshot(id) // includes retired pages kept for notes
    const ids = 'SELECT id FROM documents WHERE site_id = ?'
    const rawCaptures = this.db.prepare(`SELECT image_path FROM notes WHERE doc_id IN (${ids}) AND image_path IS NOT NULL
      UNION SELECT image_path FROM chat_messages WHERE doc_id IN (${ids}) AND image_path IS NOT NULL
      UNION SELECT image_path FROM chat_messages WHERE session_id IN (SELECT id FROM chat_sessions WHERE site_id = ?) AND image_path IS NOT NULL`).all(id, id, id)

    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Pre-delete site-scoped child tables via site_id index so deleting documents avoids full-table FK scans.
      this.db.prepare('DELETE FROM site_nav_nodes WHERE site_id = ?').run(id)
      this.db.prepare('DELETE FROM site_assets WHERE site_id = ?').run(id)
      this.db.prepare('DELETE FROM doc_sites WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* ignore */ }
      throw error
    }

    const pageFiles: string[] = []
    for (const page of pages) {
      if (!page.filePath) continue
      const file = path.resolve(this.rootDir, page.filePath)
      if (isPathInsideDir(file, filesDir)) pageFiles.push(file)
    }
    const assets = path.join(filesDir, `site-${id}-assets`)
    const assetsDir = isPathInsideDir(assets, filesDir) ? assets : null

    const uniqueCaps = Array.from(new Set(rawCaptures.map(row => String(row.image_path)).filter(Boolean)))
    const captures: string[] = []
    if (uniqueCaps.length > 0) {
      const checkNoteStmt = this.db.prepare('SELECT 1 FROM notes WHERE image_path = ? LIMIT 1')
      const checkChatStmt = this.db.prepare('SELECT 1 FROM chat_messages WHERE image_path = ? LIMIT 1')
      for (const rel of uniqueCaps) {
        if (checkNoteStmt.get(rel) || checkChatStmt.get(rel)) continue
        const absCap = path.resolve(this.rootDir, rel)
        if (isPathInsideDir(absCap, capturesDir)) captures.push(absCap)
      }
    }
    return { pageFiles, assetsDir, captures }
  }

  deleteSite(id: string): void {
    const { pageFiles, assetsDir, captures } = this.deleteSiteRecords(id)
    for (const file of pageFiles) fs.rmSync(file, { force: true })
    if (assetsDir) fs.rmSync(assetsDir, { recursive: true, force: true })
    for (const absCap of captures) {
      try { fs.rmSync(absCap, { force: true }) } catch { /* ignore */ }
    }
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

  searchSiteChunks(siteId: string, query: string, limit = 6): Array<DocChunk & { docTitle: string }> {
    limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(20, limit)) : 6
    const trimmed = query.trim().slice(0, 240)
    if (!trimmed) return []

    const nonCjkTokens = (
      trimmed
        .replace(/[\u4e00-\u9fff]+/g, ' ')
        .match(/[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu) ?? []
    ).filter((token) => token.length >= 2)
    const cjkTokens = buildCjkBigrams(trimmed).split(/\s+/).filter(Boolean)
    const uniqueNonCjk = [...new Set(nonCjkTokens)]
    const uniqueCjk = [...new Set(cjkTokens)]
    const maxTokens = 16
    const cjkReserve = Math.min(uniqueCjk.length, 8)
    const nonCjkTake = Math.min(uniqueNonCjk.length, maxTokens - cjkReserve)
    const cjkTake = Math.min(uniqueCjk.length, maxTokens - nonCjkTake)
    const tokens = [...uniqueNonCjk.slice(0, nonCjkTake), ...uniqueCjk.slice(0, cjkTake)]
    if (!tokens.length) return []

    const results: Array<DocChunk & { docTitle: string }> = []
    const seen = new Set<string>()

    // Boost pages whose document title directly matches query tokens (e.g., "安装页面在哪" -> "安装")
    const titleTerms = [...new Set([...uniqueNonCjk.slice(0, 6), ...uniqueCjk.slice(0, 8)].map((t) => t.toLowerCase()))]
    if (titleTerms.length > 0) {
      const titleScore = titleTerms.map(() => 'CASE WHEN instr(lower(d.title), ?) > 0 THEN 1 ELSE 0 END').join(' + ')
      const titleRows = this.db
        .prepare(
          `SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
                  substr(dc.content, 1, 2400) AS content, d.title AS doc_title, (${titleScore}) AS tscore
           FROM documents d
           JOIN doc_chunks dc ON dc.doc_id = d.id AND dc.chunk_index = 0
           WHERE d.site_id = ? AND d.source_removed = 0 AND d.file_path IS NOT NULL
           ORDER BY tscore DESC, length(d.title) ASC, d.nav_order ASC
           LIMIT 2`
        )
        .all(...titleTerms, siteId) as unknown as Array<RawChunkRow & { doc_title: string; tscore: number }>
      for (const row of titleRows) {
        if (Number(row.tscore) <= 0) continue
        const key = `${row.doc_id}:${row.chunk_index}`
        if (seen.has(key)) continue
        seen.add(key)
        results.push({ ...mapChunk(row), docTitle: String(row.doc_title ?? '') })
      }
    }

    const ftsExpr = tokens.map((token) => `"${token.replace(/"/g, '')}"`).join(' OR ')
    try {
      const rows = this.db
        .prepare(
          `SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
                  substr(dc.content, 1, 2400) AS content, d.title AS doc_title
           FROM doc_chunks_fts fts
           JOIN doc_chunks dc ON dc.rowid = fts.rowid
           JOIN documents d ON d.id = dc.doc_id
           WHERE d.site_id = ? AND d.source_removed = 0 AND d.file_path IS NOT NULL
             AND doc_chunks_fts MATCH ?
           ORDER BY bm25(doc_chunks_fts, 3.0, 1.0, 1.0) ASC
           LIMIT ?`
        )
        .all(siteId, ftsExpr, limit) as unknown as Array<RawChunkRow & { doc_title: string }>
      for (const row of rows) {
        if (results.length >= limit) break
        const key = `${row.doc_id}:${row.chunk_index}`
        if (seen.has(key)) continue
        seen.add(key)
        results.push({ ...mapChunk(row), docTitle: String(row.doc_title ?? '') })
      }
    } catch {
      // keep any title-matched results
    }
    return results.slice(0, limit)
  }

  getSiteTocSummary(siteId: string, query?: string): SiteTocSummary {
    const topRows = this.db
      .prepare(
        `SELECT title FROM site_nav_nodes
         WHERE site_id = ? AND parent_key IS NULL
         ORDER BY node_key ASC LIMIT 18`
      )
      .all(siteId) as unknown as Array<{ title: string }>
    const topLevel = topRows.map((r) => String(r.title ?? '').trim()).filter(Boolean)

    const matchedPages: Array<{ docId: string; title: string; breadcrumb: string }> = []
    const trimmed = (query ?? '').trim().slice(0, 180)
    if (trimmed) {
      const nonCjk = (trimmed.replace(/[\u4e00-\u9fff]+/g, ' ').match(/[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu) ?? [])
        .filter((t) => t.length >= 2)
        .map((t) => t.toLowerCase())
      const cjk = buildCjkBigrams(trimmed).split(/\s+/).filter(Boolean)
      const terms = [...new Set([...nonCjk.slice(0, 6), ...cjk.slice(0, 8)])]
      if (terms.length > 0) {
        const scoreExpr = terms.map(() => 'CASE WHEN instr(lower(title), ?) > 0 THEN 1 ELSE 0 END').join(' + ')
        const rows = this.db
          .prepare(
            `SELECT id, title, (${scoreExpr}) AS score
             FROM documents
             WHERE site_id = ? AND source_removed = 0 AND file_path IS NOT NULL
             ORDER BY score DESC, length(title) ASC, nav_order ASC
             LIMIT 6`
          )
          .all(...terms, siteId) as unknown as Array<{ id: string; title: string; score: number }>
        for (const r of rows) {
          if (Number(r.score) <= 0) continue
          const crumb = this.getSiteBreadcrumb(siteId, r.id)
          matchedPages.push({
            docId: r.id,
            title: String(r.title ?? ''),
            breadcrumb: crumb.length ? crumb.join(' > ') : String(r.title ?? '')
          })
        }
      }
    }
    return { topLevel, matchedPages }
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


export async function cleanupSiteFilesAsync(files: {
  pageFiles: string[]
  assetsDir: string | null
  captures: string[]
}): Promise<void> {
  const fsp = fs.promises
  const targets = [...files.pageFiles, ...files.captures]
  const batchSize = 32
  for (let i = 0; i < targets.length; i += batchSize) {
    await Promise.allSettled(
      targets.slice(i, i + batchSize).map((file) => fsp.rm(file, { force: true }))
    )
  }
  if (files.assetsDir) {
    await fsp.rm(files.assetsDir, { recursive: true, force: true }).catch(() => {})
  }
}
