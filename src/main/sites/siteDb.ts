import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type {
  DocChunk,
  DocChunkInput,
  DocSite,
  SiteDeleteSummary,
  SiteNavNode,
  SitePage,
  SiteTocSummary
} from '../../shared/types'
import type { NavEntry, NavPosition } from './siteNavigation'
import type { PageChange, PageInputs, SiteDocState } from './snapshot'

interface RawChunkRow {
  id: string
  doc_id: string
  chunk_index: number
  page_number: number | null
  heading_path: string | null
  content: string
}

type AssetKind = 'site' | 'origin' | 'external'

function buildCjkBigrams(text: string): string[] {
  const out: string[] = []
  for (const seg of text.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i < seg.length - 1; i++) out.push(seg.slice(i, i + 2))
  }
  return out
}

function tokenizeQuery(query: string, maxLen: number) {
  const trimmed = query.trim().slice(0, maxLen)
  if (!trimmed) return { nonCjk: [] as string[], cjk: [] as string[] }
  const nonCjk = [
    ...new Set(
      (trimmed.replace(/[\u4e00-\u9fff]+/g, ' ').match(/[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu) ?? [])
        .filter((t) => t.length >= 2)
    )
  ]
  return { nonCjk, cjk: [...new Set(buildCjkBigrams(trimmed))] }
}

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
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

export class SiteDatabase {
  constructor(
    private readonly db: DatabaseSync,
    private readonly rootDir: string,
    private readonly writeChunksFn: (docId: string, chunks: DocChunkInput[]) => void
  ) {}

  private tx<T>(fn: () => T, immediate = false): T {
    this.db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const res = fn()
      this.db.exec('COMMIT')
      return res
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* ignore */ }
      throw error
    }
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
    return rows.map((row) => ({ ...row, format: 'html', isFavorite: !!row.isFavorite }) as DocSite)
  }

  getDocSite(siteId: string): DocSite | null {
    return this.listDocSites(siteId)[0] ?? null
  }

  listSitePages(siteId: string): SitePage[] {
    return this.db.prepare(`SELECT id, site_path AS path, title, file_path IS NOT NULL AS ready
      FROM documents WHERE site_id = ? AND NOT source_removed ORDER BY nav_order`).all(siteId).map((r) => ({
      id: String(r.id), path: String(r.path), title: String(r.title), ready: Boolean(r.ready)
    }))
  }

  siteNavChildren(siteId: string, parent: number | null): SiteNavNode[] {
    return this.db.prepare(`SELECT n.node_key AS key, COALESCE(n.title,d.title) AS title, n.doc_id AS docId, n.fragment,
      d.file_path IS NOT NULL AS ready, EXISTS(SELECT 1 FROM site_nav_nodes c WHERE c.site_id=n.site_id AND c.parent_key=n.node_key) AS children
      FROM site_nav_nodes n LEFT JOIN documents d ON d.id=n.doc_id WHERE n.site_id=? AND n.parent_key IS ?
      ORDER BY CASE WHEN n.title IS NULL THEN d.nav_order ELSE n.node_key END`).all(siteId, parent).map((r) => ({
      key: Number(r.key), title: String(r.title), docId: r.docId as string | null,
      fragment: String(r.fragment), ready: !!r.ready, children: !!r.children
    }))
  }

  siteNavTrail(siteId: string, docId: string, fragment: string): number[] {
    return this.db.prepare(`WITH RECURSIVE target AS (
      SELECT node_key, parent_key FROM site_nav_nodes WHERE site_id=? AND doc_id=? AND fragment IN (?, '')
      ORDER BY (fragment=?) DESC, node_key LIMIT 1), trail(k,p,depth) AS (
      SELECT node_key,parent_key,0 FROM target UNION ALL
      SELECT n.node_key,n.parent_key,t.depth+1 FROM trail t JOIN site_nav_nodes n ON n.site_id=? AND n.node_key=t.p)
      SELECT k FROM trail ORDER BY depth DESC`).all(siteId, docId, fragment, fragment, siteId).map((r) => Number(r.k))
  }

  getSiteBreadcrumb(siteId: string, docId: string): string[] {
    const keys = this.siteNavTrail(siteId, docId, '')
    if (!keys.length) return []
    const stmt = this.db.prepare(`SELECT COALESCE(n.title, d.title) AS title
      FROM site_nav_nodes n LEFT JOIN documents d ON d.id = n.doc_id WHERE n.site_id = ? AND n.node_key = ?`)
    return keys.map((k) => (stmt.get(siteId, k) as { title: string | null } | undefined)?.title?.trim() ?? '').filter(Boolean)
  }

  siteNavEntries(siteId: string): NavEntry[] {
    return this.db.prepare(`SELECT n.node_key AS key, n.parent_key AS parent, n.title, d.site_path AS path, n.fragment
      FROM site_nav_nodes n LEFT JOIN documents d ON d.id=n.doc_id WHERE n.site_id=? ORDER BY n.node_key`).all(siteId) as unknown as NavEntry[]
  }

  private replaceSiteNav(siteId: string, entries: NavEntry[], byPath: Map<string, string>) {
    this.db.prepare('DELETE FROM site_nav_nodes WHERE site_id=?').run(siteId)
    const add = this.db.prepare('INSERT INTO site_nav_nodes(site_id,node_key,parent_key,title,doc_id,fragment) VALUES(?,?,?,?,?,?)')
    for (const n of entries) add.run(siteId, n.key, n.parent, n.title, n.path === null ? null : byPath.get(n.path)!, n.fragment)
  }

  siteNeighbors(id: string) {
    const neighbor = (prev: boolean) => this.db.prepare(`SELECT d.id, d.title FROM documents p JOIN documents d ON d.site_id = p.site_id
      WHERE p.id = ? AND NOT p.source_removed AND NOT d.source_removed AND d.file_path IS NOT NULL
      AND d.nav_order ${prev ? '<' : '>'} p.nav_order ORDER BY d.nav_order ${prev ? 'DESC' : 'ASC'} LIMIT 1`).get(id) as { id: string; title: string } | undefined
    return { previous: neighbor(true) ?? null, next: neighbor(false) ?? null }
  }

  private writeNavigation(siteId: string, positions: NavPosition[]) {
    const set = this.db.prepare('UPDATE documents SET nav_order = ? WHERE site_id = ? AND site_path = ?')
    for (const p of positions) set.run(p.order, siteId, p.path)
  }

  setInitialNavigation(siteId: string, positions: NavPosition[], entries?: NavEntry[]) {
    this.tx(() => {
      this.writeNavigation(siteId, positions)
      if (entries) this.replaceSiteNav(siteId, entries, new Map(this.listSitePages(siteId).map((p) => [p.path, p.id])))
    })
  }

  siteSnapshot(siteId: string) {
    const site = this.db.prepare('SELECT source_root AS root, profile_id AS profile, scope_key AS scope, title, revision FROM doc_sites WHERE id = ?')
      .get(siteId) as { root: string; profile: string; scope: string | null; title: string; revision: number } | undefined
    if (!site) throw new Error('文档站不存在')
    const pages = this.db.prepare(`SELECT id, site_path AS path, file_path AS filePath, file_hash AS hash, title,
      nav_order AS "order", site_inputs AS inputs, source_removed AS removed FROM documents WHERE site_id = ?`).all(siteId) as unknown as SiteDocState[]
    return { ...site, pages }
  }

  publishSiteDelta(
    siteId: string, revision: number, title: string, changes: PageChange[], missing: string[],
    loadChunks: (docId: string) => DocChunkInput[], checkCancel: () => void, nav: NavPosition[], entries?: NavEntry[]
  ): void {
    this.tx(() => {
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
        if (page.content) this.writeChunksFn(page.id, loadChunks(page.id))
      }
      this.writeNavigation(siteId, nav)
      if (entries) this.replaceSiteNav(siteId, entries, new Map(this.listSitePages(siteId).map((p) => [p.path, p.id])))
      const drop = this.db.prepare(`DELETE FROM documents WHERE id = ? AND site_id = ?
        AND NOT EXISTS (SELECT 1 FROM notes WHERE doc_id = documents.id)
        AND NOT EXISTS (SELECT 1 FROM chat_sessions WHERE doc_id = documents.id)`)
      const retain = this.db.prepare('UPDATE documents SET source_removed = 1 WHERE id = ? AND site_id = ?')
      for (const id of missing) if (!drop.run(id, siteId).changes) retain.run(id, siteId)
      checkCancel()
    }, true)
  }

  beginSite(
    root: string, title: string, profile: string, pages: { path: string; title: string }[], entries: NavEntry[],
    scope: string | null = null, pageId: (siteId: string, path: string) => string = () => crypto.randomUUID(), lazyAssets = false
  ): string {
    const existing = this.db.prepare('SELECT id, profile_id, scope_key FROM doc_sites WHERE source_root = ?').get(root)
    if (existing) {
      if (existing.profile_id !== profile || existing.scope_key !== scope) throw new Error('文档首页的语言、版本或站点类型已变化')
      return String(existing.id)
    }
    const siteId = crypto.randomUUID(), now = Date.now()
    return this.tx(() => {
      this.db.prepare('INSERT INTO doc_sites(id, title, profile_id, source_root, scope_key, lazy_assets) VALUES (?, ?, ?, ?, ?, ?)')
        .run(siteId, title, profile, root, scope, lazyAssets ? 1 : 0)
      const reserve = this.db.prepare(`INSERT INTO documents
        (id, site_id, site_path, nav_order, title, format, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'html', ?, ?)`)
      pages.forEach((p, i) => reserve.run(pageId(siteId, p.path), siteId, p.path, i, p.title, now, now))
      this.replaceSiteNav(siteId, entries, new Map(this.listSitePages(siteId).map((p) => [p.path, p.id])))
      return siteId
    })
  }

  discardPendingSitePage(siteId: string, docId: string) {
    this.db.prepare('DELETE FROM documents WHERE site_id = ? AND id = ? AND file_path IS NULL').run(siteId, docId)
  }

  publishInitialPage(docId: string, filePath: string, fileHash: string, chunks: DocChunkInput[], title: string, inputs: PageInputs): void {
    this.tx(() => {
      const updated = this.db.prepare(`UPDATE documents SET file_path = ?, file_hash = ?, title = ?, site_inputs = ?, updated_at = ?
        WHERE id = ? AND site_id IS NOT NULL AND file_path IS NULL`).run(filePath, fileHash, title, JSON.stringify(inputs), Date.now(), docId)
      if (updated.changes !== 1) throw new Error('页面已导入或不存在')
      this.writeChunksFn(docId, chunks)
    })
  }

  siteExists(siteId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM doc_sites WHERE id = ?').get(siteId))
  }

  isSiteLazyAssets(siteId: string): boolean {
    return Boolean((this.db.prepare('SELECT lazy_assets AS lazy FROM doc_sites WHERE id = ?').get(siteId) as { lazy: number } | undefined)?.lazy)
  }

  registerSiteAssets(siteId: string, assets: Array<{ stored: string; remoteUrl: string; kind: AssetKind }>): void {
    if (!assets.length) return
    const upsert = this.db.prepare(`INSERT INTO site_assets (site_id, stored, remote_url, kind) VALUES (?, ?, ?, ?)
      ON CONFLICT(site_id, stored) DO UPDATE SET remote_url = excluded.remote_url, kind = excluded.kind,
      cached = CASE WHEN site_assets.cached = 2 THEN 0 ELSE site_assets.cached END`)
    this.tx(() => { for (const a of assets) upsert.run(siteId, a.stored, a.remoteUrl, a.kind) })
  }

  getSiteAsset(siteId: string, stored: string) {
    return (this.db.prepare(`SELECT a.site_id AS siteId, a.stored, a.remote_url AS remoteUrl, a.kind, a.mime, a.stamp, a.cached, s.source_root AS siteRoot
      FROM site_assets a JOIN doc_sites s ON s.id = a.site_id WHERE a.site_id = ? AND a.stored = ?`).get(siteId, stored) as {
      siteId: string; stored: string; remoteUrl: string; kind: AssetKind;
      mime: string | null; stamp: string | null; cached: number; siteRoot: string
    } | undefined) ?? null
  }

  listPendingSiteAssets(siteId: string) {
    return this.db.prepare(`SELECT a.stored, a.remote_url AS remoteUrl, a.kind, s.source_root AS siteRoot
      FROM site_assets a JOIN doc_sites s ON s.id = a.site_id WHERE a.site_id = ? AND a.cached = 0`)
      .all(siteId) as Array<{ stored: string; remoteUrl: string; kind: AssetKind; siteRoot: string }>
  }

  markSiteAssetCached(siteId: string, stored: string, mime: string, stamp: string): boolean {
    return this.db.prepare('UPDATE site_assets SET cached = 1, mime = ?, stamp = ? WHERE site_id = ? AND stored = ?').run(mime, stamp, siteId, stored).changes > 0
  }

  markSiteAssetUnavailable(siteId: string, stored: string): boolean {
    return this.db.prepare('UPDATE site_assets SET cached = 2 WHERE site_id = ? AND stored = ?').run(siteId, stored).changes > 0
  }

  pruneSiteAssets(siteId: string, liveStored: ReadonlySet<string>): void {
    const rows = this.db.prepare('SELECT stored FROM site_assets WHERE site_id = ?').all(siteId) as Array<{ stored: string }>
    const drop = this.db.prepare('DELETE FROM site_assets WHERE site_id = ? AND stored = ?')
    this.tx(() => { for (const r of rows) if (!liveStored.has(r.stored)) drop.run(siteId, r.stored) })
  }

  getSiteDeleteSummary(id: string): SiteDeleteSummary {
    const pages = 'SELECT id FROM documents WHERE site_id = ?'
    return this.db.prepare(`SELECT (SELECT COUNT(file_path) FROM documents WHERE site_id=?) AS pages,
      (SELECT COUNT(*) FROM notes WHERE doc_id IN (${pages})) AS notes,
      (SELECT COUNT(*) FROM chat_sessions WHERE site_id = ? OR doc_id IN (${pages})) AS sessions`).get(id, id, id, id) as unknown as SiteDeleteSummary
  }

  deleteSiteRecords(id: string): { pageFiles: string[]; assetsDir: string | null; captures: string[] } {
    const filesDir = path.join(this.rootDir, 'files')
    const capturesDir = path.join(this.rootDir, 'captures')
    const { pages } = this.siteSnapshot(id)
    const ids = 'SELECT id FROM documents WHERE site_id = ?'
    const rawCaptures = this.db.prepare(`SELECT image_path FROM notes WHERE doc_id IN (${ids}) AND image_path IS NOT NULL
      UNION SELECT image_path FROM chat_messages WHERE doc_id IN (${ids}) AND image_path IS NOT NULL
      UNION SELECT image_path FROM chat_messages WHERE session_id IN (SELECT id FROM chat_sessions WHERE site_id = ?) AND image_path IS NOT NULL`).all(id, id, id)

    this.tx(() => {
      this.db.prepare('DELETE FROM site_nav_nodes WHERE site_id = ?').run(id)
      this.db.prepare('DELETE FROM site_assets WHERE site_id = ?').run(id)
      this.db.prepare('DELETE FROM shelf_group_items WHERE item_owner = ? AND item_id = ?').run('site', id)
      this.db.prepare('DELETE FROM doc_sites WHERE id = ?').run(id)
    }, true)

    const pageFiles = pages
      .filter((p) => p.filePath)
      .map((p) => path.resolve(this.rootDir, p.filePath!))
      .filter((f) => isPathInsideDir(f, filesDir))
    const assets = path.join(filesDir, `site-${id}-assets`)
    const assetsDir = isPathInsideDir(assets, filesDir) ? assets : null

    const uniqueCaps = [...new Set(rawCaptures.map((r) => String(r.image_path)).filter(Boolean))]
    const captures: string[] = []
    if (uniqueCaps.length) {
      const hasNote = this.db.prepare('SELECT 1 FROM notes WHERE image_path = ? LIMIT 1')
      const hasChat = this.db.prepare('SELECT 1 FROM chat_messages WHERE image_path = ? LIMIT 1')
      for (const rel of uniqueCaps) {
        if (hasNote.get(rel) || hasChat.get(rel)) continue
        const abs = path.resolve(this.rootDir, rel)
        if (isPathInsideDir(abs, capturesDir)) captures.push(abs)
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

  searchSiteChunks(siteId: string, query: string, limit = 6): Array<DocChunk & { docTitle: string }> {
    limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(20, limit)) : 6
    const { nonCjk, cjk } = tokenizeQuery(query, 240)
    const cjkReserve = Math.min(cjk.length, 8)
    const nonCjkTake = Math.min(nonCjk.length, 16 - cjkReserve)
    const tokens = [...nonCjk.slice(0, nonCjkTake), ...cjk.slice(0, 16 - nonCjkTake)]
    if (!tokens.length) return []

    const results: Array<DocChunk & { docTitle: string }> = []
    const seen = new Set<string>()
    const pushRow = (row: RawChunkRow & { doc_title: string }) => {
      const key = `${row.doc_id}:${row.chunk_index}`
      if (seen.has(key)) return
      seen.add(key)
      results.push({ ...mapChunk(row), docTitle: String(row.doc_title ?? '') })
    }

    const titleTerms = [...new Set([...nonCjk.slice(0, 6), ...cjk.slice(0, 8)].map((t) => t.toLowerCase()))]
    if (titleTerms.length) {
      const score = titleTerms.map(() => 'CASE WHEN instr(lower(d.title), ?) > 0 THEN 1 ELSE 0 END').join(' + ')
      const titleRows = this.db.prepare(`SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
        substr(dc.content, 1, 2400) AS content, d.title AS doc_title, (${score}) AS tscore
        FROM documents d JOIN doc_chunks dc ON dc.doc_id = d.id AND dc.chunk_index = 0
        WHERE d.site_id = ? AND d.source_removed = 0 AND d.file_path IS NOT NULL
        ORDER BY tscore DESC, length(d.title) ASC, d.nav_order ASC LIMIT 2`)
        .all(...titleTerms, siteId) as unknown as Array<RawChunkRow & { doc_title: string; tscore: number }>
      for (const row of titleRows) if (Number(row.tscore) > 0) pushRow(row)
    }

    const ftsExpr = tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
    try {
      const rows = this.db.prepare(`SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
        substr(dc.content, 1, 2400) AS content, d.title AS doc_title
        FROM doc_chunks_fts fts JOIN doc_chunks dc ON dc.rowid = fts.rowid JOIN documents d ON d.id = dc.doc_id
        WHERE d.site_id = ? AND d.source_removed = 0 AND d.file_path IS NOT NULL AND doc_chunks_fts MATCH ?
        ORDER BY bm25(doc_chunks_fts, 3.0, 1.0, 1.0) ASC LIMIT ?`).all(siteId, ftsExpr, limit) as unknown as Array<RawChunkRow & { doc_title: string }>
      for (const row of rows) {
        if (results.length >= limit) break
        pushRow(row)
      }
    } catch { /* keep title-matched results */ }
    return results.slice(0, limit)
  }

  getSiteTocSummary(siteId: string, query?: string): SiteTocSummary {
    const topRows = this.db.prepare('SELECT title FROM site_nav_nodes WHERE site_id = ? AND parent_key IS NULL ORDER BY node_key ASC LIMIT 18')
      .all(siteId) as unknown as Array<{ title: string }>
    const topLevel = topRows.map((r) => String(r.title ?? '').trim()).filter(Boolean)
    const matchedPages: Array<{ docId: string; title: string; breadcrumb: string }> = []
    const { nonCjk, cjk } = tokenizeQuery(query ?? '', 180)
    const terms = [...new Set([...nonCjk.slice(0, 6).map((t) => t.toLowerCase()), ...cjk.slice(0, 8)])]
    if (terms.length) {
      const score = terms.map(() => 'CASE WHEN instr(lower(title), ?) > 0 THEN 1 ELSE 0 END').join(' + ')
      const rows = this.db.prepare(`SELECT id, title, (${score}) AS score FROM documents
        WHERE site_id = ? AND source_removed = 0 AND file_path IS NOT NULL
        ORDER BY score DESC, length(title) ASC, nav_order ASC LIMIT 6`)
        .all(...terms, siteId) as unknown as Array<{ id: string; title: string; score: number }>
      for (const r of rows) {
        if (Number(r.score) <= 0) continue
        const crumb = this.getSiteBreadcrumb(siteId, r.id)
        matchedPages.push({ docId: r.id, title: String(r.title ?? ''), breadcrumb: crumb.length ? crumb.join(' > ') : String(r.title ?? '') })
      }
    }
    return { topLevel, matchedPages }
  }
}

export async function cleanupSiteFilesAsync(files: { pageFiles: string[]; assetsDir: string | null; captures: string[] }): Promise<void> {
  const targets = [...files.pageFiles, ...files.captures]
  for (let i = 0; i < targets.length; i += 32) {
    await Promise.allSettled(targets.slice(i, i + 32).map((f) => fs.promises.rm(f, { force: true })))
  }
  if (files.assetsDir) await fs.promises.rm(files.assetsDir, { recursive: true, force: true }).catch(() => {})
}
