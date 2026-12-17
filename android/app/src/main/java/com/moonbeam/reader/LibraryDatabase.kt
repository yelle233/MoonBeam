package com.moonbeam.reader

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.database.sqlite.SQLiteStatement
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.Calendar
import java.util.Locale
import java.util.UUID

class LibraryDatabase(
    context: Context,
    private val rootDir: File
) : SQLiteOpenHelper(context, File(rootDir, "library.db").absolutePath, null, 6) {

    val filesDir: File = File(rootDir, "files").apply { mkdirs() }
    val capturesDir: File = File(rootDir, "captures").apply { mkdirs() }

    private val ftsAvailable: Boolean by lazy {
        try {
            readableDatabase.rawQuery("SELECT 1 FROM doc_chunks_fts LIMIT 0", null).close()
            true
        } catch (_: Exception) {
            false
        }
    }

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.setForeignKeyConstraintsEnabled(true)
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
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
            )
            """.trimIndent()
        )
        db.execSQL(
            """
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
              nav_order INTEGER NOT NULL DEFAULT 0,
              site_inputs TEXT,
              source_removed INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS reading_days (
              day TEXT NOT NULL,
              doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
              duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
              PRIMARY KEY (day, doc_id)
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_reading_days_doc ON reading_days(doc_id)")
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS document_covers (
              doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
              id TEXT NOT NULL,
              png BLOB NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS doc_chunks (
              id TEXT PRIMARY KEY,
              doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
              chunk_index INTEGER NOT NULL,
              page_number INTEGER,
              heading_path TEXT,
              content TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc ON doc_chunks(doc_id, chunk_index)")
        db.execSQL(
            """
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
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_notes_doc ON notes(doc_id, created_at)")
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS chat_sessions (
              id TEXT PRIMARY KEY,
              doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
              site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE,
              document_version TEXT NOT NULL DEFAULT '',
              title TEXT NOT NULL DEFAULT '新对话',
              archived_at INTEGER,
              checkpoint_summary TEXT NOT NULL DEFAULT '',
              checkpoint_through_id TEXT,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL,
              CHECK ((doc_id IS NOT NULL) != (site_id IS NOT NULL))
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_sessions_doc ON chat_sessions(doc_id, updated_at DESC)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_sessions_site ON chat_sessions(site_id, updated_at DESC)")
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS chat_messages (
              id TEXT PRIMARY KEY,
              doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
              session_id TEXT,
              role TEXT NOT NULL,
              content TEXT NOT NULL,
              quote_text TEXT,
              image_path TEXT,
              sources_json TEXT,
              evidence_json TEXT,
              usage_json TEXT,
              created_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_doc ON chat_messages(doc_id, created_at)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages(session_id, created_at)")
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS tutor_replays (
              session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
              payload TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pdf_index_progress (
              doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
              next_page INTEGER NOT NULL DEFAULT 1,
              total_pages INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent()
        )
        createSiteTables(db)
        createChunkFts(db)
        createShelfTables(db)
    }

    private fun createSiteIndexes(db: SQLiteDatabase) {
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_site_path ON documents(site_id, site_path)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_site_order ON documents(site_id, nav_order) WHERE NOT source_removed")
    }

    private fun createSiteTables(db: SQLiteDatabase) {
        createSiteIndexes(db)
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS site_nav_nodes (
              site_id TEXT NOT NULL REFERENCES doc_sites(id) ON DELETE CASCADE,
              node_key INTEGER NOT NULL,
              parent_key INTEGER,
              title TEXT,
              doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
              fragment TEXT NOT NULL,
              PRIMARY KEY (site_id, node_key)
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_site_nav_children ON site_nav_nodes(site_id, parent_key, node_key)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_site_nav_target ON site_nav_nodes(site_id, doc_id, fragment)")
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS site_covers (
              site_id TEXT PRIMARY KEY REFERENCES doc_sites(id) ON DELETE CASCADE,
              id TEXT NOT NULL,
              png BLOB NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS site_assets (
              site_id TEXT NOT NULL REFERENCES doc_sites(id) ON DELETE CASCADE,
              stored TEXT NOT NULL,
              remote_url TEXT NOT NULL,
              kind TEXT NOT NULL CHECK (kind IN ('site', 'origin', 'external')),
              mime TEXT,
              stamp TEXT,
              cached INTEGER NOT NULL DEFAULT 0 CHECK (cached IN (0, 1, 2)),
              PRIMARY KEY (site_id, stored)
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_site_assets_pending ON site_assets(site_id, cached)")
    }

    // FTS4 with explicit docid = doc_chunks.rowid. Chunks are indexed with CJK bigrams so
    // Chinese text is searchable without a segmenter. Failure leaves ftsAvailable false and search uses LIKE.
    private fun createChunkFts(db: SQLiteDatabase) {
        try {
            db.execSQL(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts4(
                  heading_path,
                  content,
                  cjk_bigrams,
                  tokenize=unicode61
                )
                """.trimIndent()
            )
        } catch (_: Exception) {
            // FTS4 unavailable on this build; search falls back to LIKE.
        }
    }

    private fun createShelfTables(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS shelf_groups (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              sort_order INTEGER NOT NULL DEFAULT 0,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS shelf_group_items (
              group_id TEXT NOT NULL REFERENCES shelf_groups(id) ON DELETE CASCADE,
              item_id TEXT NOT NULL,
              item_owner TEXT NOT NULL DEFAULT 'document' CHECK (item_owner IN ('document', 'site')),
              added_at INTEGER NOT NULL,
              PRIMARY KEY (group_id, item_id, item_owner)
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_shelf_groups_order ON shelf_groups(sort_order, created_at)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_shelf_group_items_item ON shelf_group_items(item_owner, item_id)")
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS shelf_group_covers (
              group_id TEXT PRIMARY KEY REFERENCES shelf_groups(id) ON DELETE CASCADE,
              id TEXT NOT NULL,
              png BLOB NOT NULL
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 5) {
            createShelfTables(db)
        }
        if (oldVersion < 2) {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS chat_sessions (
                  id TEXT PRIMARY KEY,
                  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                  document_version TEXT NOT NULL DEFAULT '',
                  title TEXT NOT NULL DEFAULT '新对话',
                  archived_at INTEGER,
                  checkpoint_summary TEXT NOT NULL DEFAULT '',
                  checkpoint_through_id TEXT,
                  created_at INTEGER NOT NULL,
                  updated_at INTEGER NOT NULL
                )
                """.trimIndent()
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_sessions_doc ON chat_sessions(doc_id, updated_at DESC)")
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS pdf_index_progress (
                  doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
                  next_page INTEGER NOT NULL DEFAULT 1,
                  total_pages INTEGER NOT NULL DEFAULT 0
                )
                """.trimIndent()
            )

            val existingCols = mutableSetOf<String>()
            db.rawQuery("PRAGMA table_info(chat_messages)", null).use { c ->
                while (c.moveToNext()) existingCols.add(c.getString(1))
            }
            for (col in listOf("session_id", "evidence_json", "usage_json")) {
                if (!existingCols.contains(col)) {
                    db.execSQL("ALTER TABLE chat_messages ADD COLUMN $col TEXT")
                }
            }
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages(session_id, created_at)")

            // Migrate legacy session-less messages into one default session per document
            val legacyDocIds = mutableListOf<String>()
            db.rawQuery(
                "SELECT DISTINCT doc_id FROM chat_messages WHERE session_id IS NULL",
                null
            ).use { c -> while (c.moveToNext()) legacyDocIds.add(c.getString(0)) }
            val now = System.currentTimeMillis()
            for (docId in legacyDocIds) {
                var title = "历史对话"
                var firstTs = now
                db.rawQuery(
                    "SELECT content, created_at FROM chat_messages WHERE session_id IS NULL AND doc_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1",
                    arrayOf(docId)
                ).use { c ->
                    if (c.moveToFirst()) {
                        val trimmed = (c.getString(0) ?: "").trim()
                        if (trimmed.isNotEmpty()) title = trimmed.take(24)
                        firstTs = c.getLong(1)
                    }
                }
                var docVersion = ""
                db.rawQuery("SELECT file_hash FROM documents WHERE id = ?", arrayOf(docId)).use { c ->
                    if (c.moveToFirst() && !c.isNull(0)) docVersion = c.getString(0) ?: ""
                }
                val sessionId = UUID.randomUUID().toString()
                val cv = ContentValues().apply {
                    put("id", sessionId)
                    put("doc_id", docId)
                    put("document_version", docVersion)
                    put("title", title)
                    put("checkpoint_summary", "")
                    put("created_at", firstTs)
                    put("updated_at", now)
                }
                db.insert("chat_sessions", null, cv)
                val upd = ContentValues().apply { put("session_id", sessionId) }
                db.update("chat_messages", upd, "session_id IS NULL AND doc_id = ?", arrayOf(docId))
            }
        }
        if (oldVersion < 3) {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS tutor_replays (
                  session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
                  payload TEXT NOT NULL
                )
                """.trimIndent()
            )
        }
        if (oldVersion < 6) {
            upgradeToSiteSchema(db)
        }
    }

    private fun tableColumns(db: SQLiteDatabase, table: String): Set<String> {
        val cols = mutableSetOf<String>()
        db.rawQuery("PRAGMA table_info($table)", null).use { c -> while (c.moveToNext()) cols.add(c.getString(1)) }
        return cols
    }

    private fun addColumnIfMissing(db: SQLiteDatabase, table: String, column: String, definition: String) {
        if (!tableColumns(db, table).contains(column)) db.execSQL("ALTER TABLE $table ADD COLUMN $column $definition")
    }

    private fun upgradeToSiteSchema(db: SQLiteDatabase) {
        db.execSQL(
            """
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
            )
            """.trimIndent()
        )
        addColumnIfMissing(db, "documents", "site_id", "TEXT REFERENCES doc_sites(id) ON DELETE CASCADE")
        addColumnIfMissing(db, "documents", "site_path", "TEXT")
        addColumnIfMissing(db, "documents", "nav_order", "INTEGER NOT NULL DEFAULT 0")
        addColumnIfMissing(db, "documents", "site_inputs", "TEXT")
        addColumnIfMissing(db, "documents", "source_removed", "INTEGER NOT NULL DEFAULT 0")
        createSiteTables(db)
        rebuildChatTablesForSites(db)
        createChunkFts(db)
        backfillChunkFts(db)
    }

    // SQLite ignores PRAGMA foreign_keys inside a transaction, and onUpgrade runs in one. Dropping
    // chat_sessions with FKs on would cascade-delete tutor_replays, so those rows are copied out and back.
    private fun rebuildChatTablesForSites(db: SQLiteDatabase) {
        if (tableColumns(db, "chat_sessions").contains("site_id")) return
        db.execSQL("DROP TABLE IF EXISTS tutor_replays_v6")
        db.execSQL("CREATE TABLE tutor_replays_v6 AS SELECT * FROM tutor_replays")
        db.execSQL("DROP TABLE tutor_replays")

        val oldSessionCols = tableColumns(db, "chat_sessions")
        db.execSQL("DROP TABLE IF EXISTS chat_sessions_v6")
        db.execSQL(
            """
            CREATE TABLE chat_sessions_v6 (
              id TEXT PRIMARY KEY,
              doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
              site_id TEXT REFERENCES doc_sites(id) ON DELETE CASCADE,
              document_version TEXT NOT NULL DEFAULT '',
              title TEXT NOT NULL DEFAULT '新对话',
              archived_at INTEGER,
              checkpoint_summary TEXT NOT NULL DEFAULT '',
              checkpoint_through_id TEXT,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL,
              CHECK ((doc_id IS NOT NULL) != (site_id IS NOT NULL))
            )
            """.trimIndent()
        )
        val sessionCols = listOf(
            "id", "doc_id", "document_version", "title", "archived_at",
            "checkpoint_summary", "checkpoint_through_id", "created_at", "updated_at"
        ).filter { it in oldSessionCols }.joinToString(", ")
        db.execSQL("INSERT INTO chat_sessions_v6 ($sessionCols) SELECT $sessionCols FROM chat_sessions")
        db.execSQL("DROP TABLE chat_sessions")
        db.execSQL("ALTER TABLE chat_sessions_v6 RENAME TO chat_sessions")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_sessions_doc ON chat_sessions(doc_id, updated_at DESC)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_sessions_site ON chat_sessions(site_id, updated_at DESC)")

        val oldMessageCols = tableColumns(db, "chat_messages")
        db.execSQL("DROP TABLE IF EXISTS chat_messages_v6")
        db.execSQL(
            """
            CREATE TABLE chat_messages_v6 (
              id TEXT PRIMARY KEY,
              doc_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
              session_id TEXT,
              role TEXT NOT NULL,
              content TEXT NOT NULL,
              quote_text TEXT,
              image_path TEXT,
              sources_json TEXT,
              evidence_json TEXT,
              usage_json TEXT,
              created_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        val messageCols = listOf(
            "id", "doc_id", "session_id", "role", "content", "quote_text", "image_path",
            "sources_json", "evidence_json", "usage_json", "created_at"
        ).filter { it in oldMessageCols }.joinToString(", ")
        db.execSQL("INSERT INTO chat_messages_v6 ($messageCols) SELECT $messageCols FROM chat_messages")
        db.execSQL("DROP TABLE chat_messages")
        db.execSQL("ALTER TABLE chat_messages_v6 RENAME TO chat_messages")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_doc ON chat_messages(doc_id, created_at)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages(session_id, created_at)")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS tutor_replays (
              session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
              payload TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("INSERT INTO tutor_replays (session_id, payload) SELECT session_id, payload FROM tutor_replays_v6")
        db.execSQL("DROP TABLE tutor_replays_v6")
    }

    private fun backfillChunkFts(db: SQLiteDatabase) {
        try {
            db.rawQuery("SELECT 1 FROM doc_chunks_fts LIMIT 0", null).close()
        } catch (_: Exception) {
            return
        }
        db.execSQL("DELETE FROM doc_chunks_fts")
        db.statement("INSERT INTO doc_chunks_fts(docid, heading_path, content, cjk_bigrams) VALUES (?, ?, ?, ?)") {
            db.rawQuery("SELECT rowid, heading_path, content FROM doc_chunks", null).use { c ->
                while (c.moveToNext()) {
                    clearBindings()
                    bindLong(1, c.getLong(0))
                    if (c.isNull(1)) bindNull(2) else bindString(2, c.getString(1))
                    bindString(3, c.getString(2) ?: "")
                    val heading = if (c.isNull(1)) "" else c.getString(1)
                    bindString(4, buildCjkBigrams("$heading ${c.getString(2) ?: ""}").joinToString(" "))
                    executeInsert()
                }
            }
        }
    }


    private fun isPathInsideDir(target: File, base: File): Boolean {
        val basePath = base.canonicalFile.toPath()
        val targetPath = target.canonicalFile.toPath()
        return targetPath != basePath && targetPath.startsWith(basePath)
    }

    private fun mapDoc(c: Cursor): JSONObject {
        val obj = JSONObject()
        obj.put("id", c.getString(c.getColumnIndexOrThrow("id")))
        obj.put("title", c.getString(c.getColumnIndexOrThrow("title")))
        obj.put("format", c.getString(c.getColumnIndexOrThrow("format")))
        obj.put("filePath", c.getString(c.getColumnIndexOrThrow("file_path")) ?: "")
        obj.put("fileHash", c.getString(c.getColumnIndexOrThrow("file_hash")) ?: "")
        val outlineIdx = c.getColumnIndexOrThrow("outline_md")
        obj.put("outlineMd", if (c.isNull(outlineIdx)) JSONObject.NULL else c.getString(outlineIdx))
        obj.put("lastScrollPos", c.getDouble(c.getColumnIndexOrThrow("last_scroll_pos")))
        obj.put("lastPdfPage", c.getInt(c.getColumnIndexOrThrow("last_pdf_page")))
        val pctIdx = c.getColumnIndexOrThrow("reading_percent")
        obj.put("readingPercent", if (c.isNull(pctIdx)) JSONObject.NULL else c.getInt(pctIdx))
        obj.put("isFavorite", c.getInt(c.getColumnIndexOrThrow("is_favorite")) == 1)
        val coverIdx = c.getColumnIndexOrThrow("cover_id")
        obj.put("coverId", if (c.isNull(coverIdx)) JSONObject.NULL else c.getString(coverIdx))
        val openedIdx = c.getColumnIndexOrThrow("last_opened_at")
        obj.put("lastOpenedAt", if (c.isNull(openedIdx)) JSONObject.NULL else c.getLong(openedIdx))
        obj.put("createdAt", c.getLong(c.getColumnIndexOrThrow("created_at")))
        obj.put("updatedAt", c.getLong(c.getColumnIndexOrThrow("updated_at")))
        val siteIdx = c.getColumnIndex("site_id")
        if (siteIdx >= 0 && !c.isNull(siteIdx)) {
            obj.put("siteId", c.getString(siteIdx))
            obj.put("sourceRemoved", c.getInt(c.getColumnIndexOrThrow("source_removed")) == 1)
        }
        return obj
    }

    private fun normalizeShelfGroupName(raw: String): String {
        val name = raw.trim()
        if (name.isEmpty()) throw IllegalArgumentException("分组名称不能为空")
        if (name.codePointCount(0, name.length) > 40) throw IllegalArgumentException("分组名称不能超过 40 个字符")
        return name
    }

    private fun shelfGroupIds(): List<String> {
        val ids = mutableListOf<String>()
        readableDatabase.rawQuery(
            "SELECT id FROM shelf_groups ORDER BY sort_order ASC, created_at ASC",
            null
        ).use { c -> while (c.moveToNext()) ids.add(c.getString(0)) }
        return ids
    }

    private fun assertUniqueShelfGroupName(name: String, excludeId: String?) {
        val key = name.lowercase()
        readableDatabase.rawQuery("SELECT id, name FROM shelf_groups", null).use { c ->
            while (c.moveToNext()) {
                if (c.getString(0) != excludeId && c.getString(1).lowercase() == key) {
                    throw IllegalArgumentException("已存在同名分组")
                }
            }
        }
    }

    fun listShelfGroups(): JSONArray {
        val itemsByGroup = HashMap<String, JSONArray>()
        readableDatabase.rawQuery(
            """
            SELECT shelf_group_items.group_id, shelf_group_items.item_id, shelf_group_items.item_owner
            FROM shelf_group_items
            WHERE (shelf_group_items.item_owner = 'document'
                   AND EXISTS (SELECT 1 FROM documents WHERE documents.id = shelf_group_items.item_id AND documents.site_id IS NULL))
               OR (shelf_group_items.item_owner = 'site'
                   AND EXISTS (SELECT 1 FROM doc_sites WHERE doc_sites.id = shelf_group_items.item_id))
            ORDER BY shelf_group_items.added_at ASC
            """.trimIndent(),
            null
        ).use { c ->
            while (c.moveToNext()) {
                val item = JSONObject().put("id", c.getString(1)).put("owner", c.getString(2))
                itemsByGroup.getOrPut(c.getString(0)) { JSONArray() }.put(item)
            }
        }
        val arr = JSONArray()
        readableDatabase.rawQuery(
            """
            SELECT shelf_groups.id, shelf_groups.name, shelf_groups.sort_order, shelf_groups.created_at, shelf_groups.updated_at,
                   shelf_group_covers.id AS cover_id
            FROM shelf_groups LEFT JOIN shelf_group_covers ON shelf_group_covers.group_id = shelf_groups.id
            ORDER BY shelf_groups.sort_order ASC, shelf_groups.created_at ASC
            """.trimIndent(),
            null
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject()
                        .put("id", c.getString(0))
                        .put("name", c.getString(1))
                        .put("sortOrder", c.getInt(2))
                        .put("createdAt", c.getLong(3))
                        .put("updatedAt", c.getLong(4))
                        .put("coverId", if (c.isNull(5)) JSONObject.NULL else c.getString(5))
                        .put("items", itemsByGroup[c.getString(0)] ?: JSONArray())
                )
            }
        }
        return arr
    }

    private fun requireShelfGroup(groupId: String): JSONObject {
        val groups = listShelfGroups()
        for (i in 0 until groups.length()) {
            val group = groups.getJSONObject(i)
            if (group.getString("id") == groupId) return group
        }
        throw IllegalArgumentException("分组不存在")
    }

    fun createShelfGroup(rawName: String): JSONObject {
        val name = normalizeShelfGroupName(rawName)
        assertUniqueShelfGroupName(name, null)
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        writableDatabase.execSQL(
            "INSERT INTO shelf_groups (id, name, sort_order, created_at, updated_at) VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM shelf_groups), ?, ?)",
            arrayOf<Any>(id, name, now, now)
        )
        return requireShelfGroup(id)
    }

    fun renameShelfGroup(groupId: String, rawName: String): JSONObject {
        requireShelfGroup(groupId)
        val name = normalizeShelfGroupName(rawName)
        assertUniqueShelfGroupName(name, groupId)
        writableDatabase.execSQL(
            "UPDATE shelf_groups SET name = ?, updated_at = ? WHERE id = ?",
            arrayOf<Any>(name, System.currentTimeMillis(), groupId)
        )
        return requireShelfGroup(groupId)
    }

    fun readShelfGroupCover(groupId: String, coverId: String): String? {
        readableDatabase.rawQuery(
            "SELECT png FROM shelf_group_covers WHERE group_id = ? AND id = ?",
            arrayOf(groupId, coverId)
        ).use { c ->
            if (!c.moveToFirst()) return null
            val bytes = c.getBlob(0) ?: return null
            return "data:image/png;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
        }
    }

    fun setShelfGroupCover(groupId: String, png: ByteArray): String {
        if (!shelfGroupIds().contains(groupId)) throw IllegalArgumentException("分组不存在")
        val coverId = UUID.randomUUID().toString()
        val cv = ContentValues().apply {
            put("group_id", groupId)
            put("id", coverId)
            put("png", png)
        }
        writableDatabase.insertWithOnConflict("shelf_group_covers", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        return coverId
    }

    fun resetShelfGroupCover(groupId: String) {
        writableDatabase.delete("shelf_group_covers", "group_id = ?", arrayOf(groupId))
    }

    fun deleteShelfGroup(groupId: String) {
        writableDatabase.delete("shelf_groups", "id = ?", arrayOf(groupId))
    }

    fun reorderShelfGroups(groupIds: List<String>): JSONArray {
        val existing = shelfGroupIds()
        val ordered = groupIds.distinct().filter { it in existing }
        val finalOrder = ordered + existing.filter { it !in ordered }
        writableDatabase.beginTransaction()
        try {
            finalOrder.forEachIndexed { index, id ->
                writableDatabase.execSQL("UPDATE shelf_groups SET sort_order = ? WHERE id = ?", arrayOf<Any>(index, id))
            }
            writableDatabase.setTransactionSuccessful()
        } finally {
            writableDatabase.endTransaction()
        }
        return listShelfGroups()
    }

    fun setItemShelfGroups(itemId: String, groupIds: List<String>, owner: String = "document"): JSONArray {
        if (owner != "document" && owner != "site") throw IllegalArgumentException("不支持的项目类型")
        val existsSql = if (owner == "site") "SELECT 1 FROM doc_sites WHERE id = ?" else "SELECT 1 FROM documents WHERE id = ? AND site_id IS NULL"
        val exists = readableDatabase.rawQuery(existsSql, arrayOf(itemId)).use { it.moveToFirst() }
        if (!exists) throw IllegalArgumentException("目标项目不存在")
        val validIds = shelfGroupIds()
        val targetIds = groupIds.distinct().filter { it in validIds }
        val now = System.currentTimeMillis()
        writableDatabase.beginTransaction()
        try {
            writableDatabase.delete("shelf_group_items", "item_owner = ? AND item_id = ?", arrayOf(owner, itemId))
            for (groupId in targetIds) {
                val values = ContentValues().apply {
                    put("group_id", groupId)
                    put("item_id", itemId)
                    put("item_owner", owner)
                    put("added_at", now)
                }
                writableDatabase.insert("shelf_group_items", null, values)
            }
            writableDatabase.setTransactionSuccessful()
        } finally {
            writableDatabase.endTransaction()
        }
        return listShelfGroups()
    }

    fun listDocuments(): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            """
            SELECT documents.*, document_covers.id AS cover_id
            FROM documents LEFT JOIN document_covers ON document_covers.doc_id = documents.id
            WHERE documents.site_id IS NULL
            ORDER BY updated_at DESC, created_at DESC
            """.trimIndent(),
            null
        ).use { c ->
            while (c.moveToNext()) arr.put(mapDoc(c))
        }
        return arr
    }

    fun getDocument(docId: String): JSONObject? {
        readableDatabase.rawQuery(
            """
            SELECT documents.*, document_covers.id AS cover_id
            FROM documents LEFT JOIN document_covers ON document_covers.doc_id = documents.id
            WHERE documents.id = ? AND (documents.site_id IS NULL OR documents.file_path IS NOT NULL)
            """.trimIndent(),
            arrayOf(docId)
        ).use { c ->
            return if (c.moveToFirst()) mapDoc(c) else null
        }
    }

    fun findDocumentByHash(fileHash: String): JSONObject? {
        readableDatabase.rawQuery(
            """
            SELECT documents.*, document_covers.id AS cover_id
            FROM documents LEFT JOIN document_covers ON document_covers.doc_id = documents.id
            WHERE documents.site_id IS NULL AND file_hash = ? LIMIT 1
            """.trimIndent(),
            arrayOf(fileHash)
        ).use { c ->
            return if (c.moveToFirst()) mapDoc(c) else null
        }
    }

    fun insertDocument(
        id: String,
        title: String,
        format: String,
        filePath: String,
        fileHash: String
    ): JSONObject {
        val now = System.currentTimeMillis()
        val cv = ContentValues().apply {
            put("id", id)
            put("title", title)
            put("format", format)
            put("file_path", filePath)
            put("file_hash", fileHash)
            putNull("outline_md")
            put("last_scroll_pos", 0.0)
            put("last_pdf_page", 1)
            put("is_favorite", 0)
            put("created_at", now)
            put("updated_at", now)
        }
        writableDatabase.insertOrThrow("documents", null, cv)
        return getDocument(id)!!
    }

    fun touchDocument(docId: String) {
        val cv = ContentValues().apply { put("updated_at", System.currentTimeMillis()) }
        writableDatabase.update("documents", cv, "id = ?", arrayOf(docId))
    }

    fun readDocumentCover(docId: String, coverId: String): String? {
        readableDatabase.rawQuery(
            "SELECT png FROM document_covers WHERE doc_id = ? AND id = ?",
            arrayOf(docId, coverId)
        ).use { c ->
            if (!c.moveToFirst()) return null
            val bytes = c.getBlob(0) ?: return null
            val mime = SiteHttpClient.detectImageMime(bytes) ?: "image/png"
            return "data:$mime;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
        }
    }

    fun setDocumentCover(docId: String, png: ByteArray): String {
        val coverId = UUID.randomUUID().toString()
        val cv = ContentValues().apply {
            put("doc_id", docId)
            put("id", coverId)
            put("png", png)
        }
        writableDatabase.insertWithOnConflict("document_covers", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        return coverId
    }

    fun resetDocumentCover(docId: String) {
        writableDatabase.delete("document_covers", "doc_id = ?", arrayOf(docId))
    }

    fun setDocumentFavorite(docId: String, isFavorite: Boolean, owner: String = "document") {
        val cv = ContentValues().apply { put("is_favorite", if (isFavorite) 1 else 0) }
        writableDatabase.update(if (owner == "site") "doc_sites" else "documents", cv, "id = ?", arrayOf(docId))
    }

    fun markDocumentOpened(docId: String): Long {
        val now = System.currentTimeMillis()
        val cv = ContentValues().apply { put("last_opened_at", now) }
        writableDatabase.update("documents", cv, "id = ?", arrayOf(docId))
        return now
    }

    fun updateScrollPos(docId: String, scrollPos: Double, pdfPage: Int?, readingPercent: Int?) {
        val db = writableDatabase
        val args = arrayListOf<Any?>()
        val sets = arrayListOf("last_scroll_pos = ?", "updated_at = ?")
        args.add(scrollPos)
        args.add(System.currentTimeMillis())
        if (pdfPage != null) {
            sets.add("last_pdf_page = ?")
            args.add(pdfPage)
        }
        if (readingPercent != null) {
            sets.add("reading_percent = ?")
            args.add(readingPercent.coerceIn(0, 100))
        }
        args.add(docId)
        db.execSQL("UPDATE documents SET ${sets.joinToString(", ")} WHERE id = ?", args.toTypedArray())
    }

    fun updateOutline(docId: String, outlineMd: String) {
        val cv = ContentValues().apply {
            put("outline_md", outlineMd)
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.update("documents", cv, "id = ?", arrayOf(docId))
    }

    fun recordReadingInterval(docId: String, start: Long, end: Long) {
        if (start < 0 || end <= start || end - start > 30_000L) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            var cursor = start
            val cal = Calendar.getInstance()
            while (cursor < end) {
                cal.timeInMillis = cursor
                val localDay = String.format(
                    Locale.US,
                    "%04d-%02d-%02d",
                    cal.get(Calendar.YEAR),
                    cal.get(Calendar.MONTH) + 1,
                    cal.get(Calendar.DAY_OF_MONTH)
                )
                cal.set(Calendar.HOUR_OF_DAY, 0)
                cal.set(Calendar.MINUTE, 0)
                cal.set(Calendar.SECOND, 0)
                cal.set(Calendar.MILLISECOND, 0)
                cal.add(Calendar.DAY_OF_MONTH, 1)
                val boundary = cal.timeInMillis
                val sliceEnd = if (boundary > cursor) minOf(end, boundary) else end
                val delta = sliceEnd - cursor
                db.execSQL(
                    """
                    INSERT INTO reading_days (day, doc_id, duration_ms)
                    SELECT ?, id, ? FROM documents WHERE id = ?
                    ON CONFLICT(day, doc_id) DO UPDATE SET duration_ms = duration_ms + excluded.duration_ms
                    """.trimIndent(),
                    arrayOf<Any>(localDay, delta, docId)
                )
                cursor = sliceEnd
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun listReadingDays(month: String): JSONArray {
        val arr = JSONArray()
        if (!Regex("^\\d{4}-(0[1-9]|1[0-2])$").matches(month)) return arr
        readableDatabase.rawQuery(
            """
            SELECT day, doc_id AS docId, documents.title, duration_ms AS durationMs
            FROM reading_days JOIN documents ON documents.id = reading_days.doc_id
            WHERE day BETWEEN ? AND ?
            ORDER BY day, duration_ms DESC, documents.title, doc_id
            """.trimIndent(),
            arrayOf("$month-01", "$month-31")
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject().apply {
                        put("day", c.getString(0))
                        put("docId", c.getString(1))
                        put("title", c.getString(2))
                        put("durationMs", c.getLong(3))
                    }
                )
            }
        }
        return arr
    }

    fun deleteDocument(docId: String) {
        val doc = getDocument(docId) ?: return
        val imagePaths = mutableListOf<String>()
        readableDatabase.rawQuery(
            "SELECT image_path FROM notes WHERE doc_id = ? AND image_path IS NOT NULL",
            arrayOf(docId)
        ).use { c -> while (c.moveToNext()) imagePaths.add(c.getString(0)) }
        readableDatabase.rawQuery(
            "SELECT image_path FROM chat_messages WHERE doc_id = ? AND image_path IS NOT NULL",
            arrayOf(docId)
        ).use { c -> while (c.moveToNext()) imagePaths.add(c.getString(0)) }

        writableDatabase.delete("shelf_group_items", "item_owner = ? AND item_id = ?", arrayOf("document", docId))
        purgeChunkFts("doc_id = ?", docId)
        writableDatabase.delete("documents", "id = ?", arrayOf(docId))

        val relPath = doc.optString("filePath", "")
        if (relPath.isNotEmpty()) {
            val f = File(rootDir, relPath)
            if (isPathInsideDir(f, filesDir) && f.exists()) f.delete()
        }
        val assetsDir = File(filesDir, "$docId-assets")
        if (isPathInsideDir(assetsDir, filesDir) && assetsDir.exists()) {
            assetsDir.deleteRecursively()
        }
        removeUnreferencedCaptures(imagePaths)
    }

    private fun removeUnreferencedCaptures(paths: List<String>) {
        val db = readableDatabase
        for (rel in paths.distinct()) {
            if (rel.isBlank()) continue
            var stillUsed = false
            db.rawQuery("SELECT 1 FROM notes WHERE image_path = ? LIMIT 1", arrayOf(rel)).use {
                if (it.moveToFirst()) stillUsed = true
            }
            if (!stillUsed) {
                db.rawQuery("SELECT 1 FROM chat_messages WHERE image_path = ? LIMIT 1", arrayOf(rel)).use {
                    if (it.moveToFirst()) stillUsed = true
                }
            }
            if (!stillUsed) {
                val f = File(rootDir, rel)
                if (isPathInsideDir(f, capturesDir) && f.exists()) f.delete()
            }
        }
    }

    fun cleanupOrphanCaptures() {
        if (!capturesDir.exists()) return
        val refs = hashSetOf<String>()
        readableDatabase.rawQuery(
            "SELECT DISTINCT image_path FROM notes WHERE image_path IS NOT NULL", null
        ).use { c -> while (c.moveToNext()) refs.add(File(rootDir, c.getString(0)).canonicalPath) }
        readableDatabase.rawQuery(
            "SELECT DISTINCT image_path FROM chat_messages WHERE image_path IS NOT NULL", null
        ).use { c -> while (c.moveToNext()) refs.add(File(rootDir, c.getString(0)).canonicalPath) }

        capturesDir.listFiles()?.forEach { f ->
            if (f.isFile && !refs.contains(f.canonicalPath)) f.delete()
        }
    }

    // Must run before the doc_chunks rows are deleted: FTS rows are keyed by their rowid.
    private fun purgeChunkFts(where: String, vararg args: Any?) {
        if (!ftsAvailable) return
        writableDatabase.execSQL(
            "DELETE FROM doc_chunks_fts WHERE docid IN (SELECT rowid FROM doc_chunks WHERE $where)",
            arrayOf(*args)
        )
    }

    private fun indexChunkFts(stmt: SQLiteStatement?, rowId: Long, headingPath: String?, content: String) {
        if (stmt == null) return
        stmt.clearBindings()
        stmt.bindLong(1, rowId)
        if (headingPath == null) stmt.bindNull(2) else stmt.bindString(2, headingPath)
        stmt.bindString(3, content)
        stmt.bindString(4, buildCjkBigrams("${headingPath.orEmpty()} $content").joinToString(" "))
        stmt.executeInsert()
    }

    fun replaceChunks(docId: String, chunks: JSONArray) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            replaceChunksIn(docId, chunks)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun getChunks(docId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT id, doc_id, chunk_index, page_number, heading_path, content FROM doc_chunks WHERE doc_id = ? ORDER BY chunk_index ASC",
            arrayOf(docId)
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject().apply {
                        put("id", c.getString(0))
                        put("docId", c.getString(1))
                        put("chunkIndex", c.getInt(2))
                        put("pageNumber", if (c.isNull(3)) JSONObject.NULL else c.getInt(3))
                        put("headingPath", if (c.isNull(4)) JSONObject.NULL else c.getString(4))
                        put("content", c.getString(5))
                    }
                )
            }
        }
        return arr
    }

    fun searchChunks(docId: String, query: String, limit: Int): JSONArray {
        val trimmed = query.trim()
        val res = JSONArray()
        if (trimmed.isEmpty()) return res

        val all = getChunks(docId)
        if (all.length() == 0) return res

        val tokens = trimmed
            .replace(Regex("[^\\p{L}\\p{N}\\s]+"), " ")
            .split(Regex("\\s+"))
            .map { it.trim().lowercase(Locale.ROOT) }
            .filter { it.length >= 2 }
            .take(10)

        val terms = linkedSetOf<String>()
        for (t in tokens) {
            terms.add(t)
            if (t.any { it in '\u4E00'..'\u9FFF' } && t.length >= 2) {
                for (i in 0 until t.length - 1) {
                    terms.add(t.substring(i, i + 2))
                }
            }
        }
        if (terms.isEmpty()) terms.add(trimmed.lowercase(Locale.ROOT))

        val scored = mutableListOf<Pair<JSONObject, Int>>()
        for (i in 0 until all.length()) {
            val chunk = all.getJSONObject(i)
            val heading = if (chunk.isNull("headingPath")) "" else chunk.optString("headingPath", "")
            val hay = "$heading ${chunk.optString("content", "")}".lowercase(Locale.ROOT)
            var score = 0
            for (term in terms) {
                if (hay.contains(term)) score += if (term.length >= 3) 3 else 1
            }
            if (score > 0) scored.add(chunk to score)
        }
        scored.sortByDescending { it.second }
        scored.take(limit).forEach { res.put(it.first) }
        return res
    }

    private fun mapChunk(c: Cursor): JSONObject {
        return JSONObject().apply {
            put("id", c.getString(0))
            put("docId", c.getString(1))
            put("chunkIndex", c.getInt(2))
            put("pageNumber", if (c.isNull(3)) JSONObject.NULL else c.getInt(3))
            put("headingPath", if (c.isNull(4)) JSONObject.NULL else c.getString(4))
            put("content", c.getString(5))
        }
    }

    fun getPageChunks(docId: String, pageNumber: Int, limit: Int = 3): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            """
            SELECT id, doc_id, chunk_index, page_number, heading_path, content
            FROM doc_chunks
            WHERE doc_id = ? AND page_number IS NOT NULL AND ABS(page_number - ?) <= 1
            ORDER BY ABS(page_number - ?) ASC, chunk_index ASC
            LIMIT ?
            """.trimIndent(),
            arrayOf(docId, pageNumber.toString(), pageNumber.toString(), limit.toString())
        ).use { c -> while (c.moveToNext()) arr.put(mapChunk(c)) }
        return arr
    }

    fun getNeighborChunks(docId: String, indices: Collection<Int>): JSONArray {
        val arr = JSONArray()
        val unique = indices.distinct()
        if (unique.isEmpty()) return arr
        val placeholders = unique.joinToString(",") { "?" }
        val args = mutableListOf(docId)
        args.addAll(unique.map { it.toString() })
        readableDatabase.rawQuery(
            """
            SELECT id, doc_id, chunk_index, page_number, heading_path, content
            FROM doc_chunks
            WHERE doc_id = ? AND chunk_index IN ($placeholders)
            ORDER BY chunk_index ASC
            """.trimIndent(),
            args.toTypedArray()
        ).use { c -> while (c.moveToNext()) arr.put(mapChunk(c)) }
        return arr
    }

    fun updateSessionCheckpoint(sessionId: String, summary: String, throughId: String?) {
        val cv = ContentValues().apply {
            put("checkpoint_summary", summary)
            if (throughId.isNullOrBlank()) putNull("checkpoint_through_id") else put("checkpoint_through_id", throughId)
        }
        writableDatabase.update("chat_sessions", cv, "id = ?", arrayOf(sessionId))
    }

    private fun mapNote(c: Cursor): JSONObject {
        val anchorRaw = c.getString(c.getColumnIndexOrThrow("anchor_json"))
        val anchorVal: Any = if (anchorRaw.isNullOrEmpty()) {
            JSONObject.NULL
        } else {
            try { JSONObject(anchorRaw) } catch (_: Exception) { JSONObject.NULL }
        }
        val qIdx = c.getColumnIndexOrThrow("quote_text")
        val imgIdx = c.getColumnIndexOrThrow("image_path")
        return JSONObject().apply {
            put("id", c.getString(c.getColumnIndexOrThrow("id")))
            put("docId", c.getString(c.getColumnIndexOrThrow("doc_id")))
            put("anchor", anchorVal)
            put("quoteText", if (c.isNull(qIdx)) JSONObject.NULL else c.getString(qIdx))
            put("imagePath", if (c.isNull(imgIdx)) JSONObject.NULL else c.getString(imgIdx))
            put("highlightColor", c.getString(c.getColumnIndexOrThrow("highlight_color")) ?: "amber")
            put("markStyle", if (c.getString(c.getColumnIndexOrThrow("mark_style")) == "underline") "underline" else "highlight")
            put("contentMd", c.getString(c.getColumnIndexOrThrow("content_md")) ?: "")
            put("createdAt", c.getLong(c.getColumnIndexOrThrow("created_at")))
            put("updatedAt", c.getLong(c.getColumnIndexOrThrow("updated_at")))
        }
    }

    fun listNotes(docId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT * FROM notes WHERE doc_id = ? ORDER BY created_at DESC",
            arrayOf(docId)
        ).use { c -> while (c.moveToNext()) arr.put(mapNote(c)) }
        return arr
    }

    fun createNote(input: JSONObject): JSONObject {
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val cv = ContentValues().apply {
            put("id", id)
            put("doc_id", input.getString("docId"))
            if (input.isNull("anchor")) putNull("anchor_json") else put("anchor_json", input.getJSONObject("anchor").toString())
            if (input.isNull("quoteText")) putNull("quote_text") else put("quote_text", input.optString("quoteText"))
            if (input.isNull("imagePath")) putNull("image_path") else put("image_path", input.optString("imagePath"))
            put("highlight_color", input.optString("highlightColor", "amber"))
            put("mark_style", if (input.optString("markStyle") == "underline") "underline" else "highlight")
            put("content_md", input.optString("contentMd", ""))
            put("created_at", now)
            put("updated_at", now)
        }
        writableDatabase.insertOrThrow("notes", null, cv)
        readableDatabase.rawQuery("SELECT * FROM notes WHERE id = ?", arrayOf(id)).use { c ->
            c.moveToFirst()
            return mapNote(c)
        }
    }

    fun updateNote(input: JSONObject): JSONObject {
        val id = input.getString("id")
        val cv = ContentValues().apply {
            if (input.has("contentMd") && !input.isNull("contentMd")) put("content_md", input.getString("contentMd"))
            if (input.has("highlightColor") && !input.isNull("highlightColor")) put("highlight_color", input.getString("highlightColor"))
            if (input.has("markStyle") && !input.isNull("markStyle")) {
                put("mark_style", if (input.getString("markStyle") == "underline") "underline" else "highlight")
            }
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.update("notes", cv, "id = ?", arrayOf(id))
        readableDatabase.rawQuery("SELECT * FROM notes WHERE id = ?", arrayOf(id)).use { c ->
            if (!c.moveToFirst()) throw IllegalArgumentException("Note not found: $id")
            return mapNote(c)
        }
    }

    fun deleteNote(noteId: String) {
        var img: String? = null
        readableDatabase.rawQuery("SELECT image_path FROM notes WHERE id = ?", arrayOf(noteId)).use { c ->
            if (c.moveToFirst() && !c.isNull(0)) img = c.getString(0)
        }
        writableDatabase.delete("notes", "id = ?", arrayOf(noteId))
        if (img != null) removeUnreferencedCaptures(listOf(img!!))
    }

    /**
     * Transactionally updates `anchor.pageNumber` for comic notes belonging to `docId`
     * whenever `remap[anchor.pageNumber]` maps to a different 1-based page number.
     */
    fun remapComicNotePages(docId: String, remap: Map<Int, Int>): Int {
        if (docId.isBlank() || remap.isEmpty()) return 0
        val db = writableDatabase
        db.beginTransaction()
        try {
            val updates = mutableListOf<Pair<String, String>>()
            db.rawQuery(
                "SELECT id, anchor_json FROM notes WHERE doc_id = ? AND anchor_json IS NOT NULL",
                arrayOf(docId)
            ).use { c ->
                while (c.moveToNext()) {
                    val noteId = c.getString(0)
                    val rawAnchor = c.getString(1) ?: continue
                    val anchor = try {
                        JSONObject(rawAnchor)
                    } catch (_: Exception) {
                        continue
                    }
                    if (anchor.optString("kind", "") != "comic") continue
                    val pageNum = anchor.opt("pageNumber") as? Number ?: continue
                    val oldPage = pageNum.toInt()
                    if (pageNum.toDouble() != oldPage.toDouble()) continue
                    val nextPage = remap[oldPage] ?: continue
                    if (nextPage >= 1 && nextPage != oldPage) {
                        anchor.put("pageNumber", nextPage)
                        updates.add(noteId to anchor.toString())
                    }
                }
            }
            val now = System.currentTimeMillis()
            for ((noteId, newAnchorJson) in updates) {
                val cv = ContentValues().apply {
                    put("anchor_json", newAnchorJson)
                    put("updated_at", now)
                }
                db.update("notes", cv, "id = ?", arrayOf(noteId))
            }
            db.setTransactionSuccessful()
            return updates.size
        } finally {
            db.endTransaction()
        }
    }

    private fun mapChat(c: Cursor): JSONObject {
        val qIdx = c.getColumnIndexOrThrow("quote_text")
        val imgIdx = c.getColumnIndexOrThrow("image_path")
        val srcIdx = c.getColumnIndexOrThrow("sources_json")
        val sources = if (c.isNull(srcIdx)) JSONArray() else try { JSONArray(c.getString(srcIdx)) } catch (_: Exception) { JSONArray() }
        val sessIdx = c.getColumnIndexOrThrow("session_id")
        val evIdx = c.getColumnIndexOrThrow("evidence_json")
        val useIdx = c.getColumnIndexOrThrow("usage_json")
        val evidence = if (c.isNull(evIdx)) JSONArray() else try { JSONArray(c.getString(evIdx)) } catch (_: Exception) { JSONArray() }
        val usage: Any = if (c.isNull(useIdx)) JSONObject.NULL else try { JSONObject(c.getString(useIdx)) } catch (_: Exception) { JSONObject.NULL }
        return JSONObject().apply {
            put("id", c.getString(c.getColumnIndexOrThrow("id")))
            put("sessionId", if (c.isNull(sessIdx)) JSONObject.NULL else c.getString(sessIdx))
            val docIdIdx = c.getColumnIndexOrThrow("doc_id")
            put("docId", if (c.isNull(docIdIdx)) JSONObject.NULL else c.getString(docIdIdx))
            val siteSessIdx = c.getColumnIndex("session_site_id")
            if (siteSessIdx >= 0 && !c.isNull(siteSessIdx)) {
                val titleIdx = c.getColumnIndex("doc_title")
                put("docTitle", if (titleIdx < 0 || c.isNull(titleIdx)) JSONObject.NULL else c.getString(titleIdx))
            }
            put("role", if (c.getString(c.getColumnIndexOrThrow("role")) == "assistant") "assistant" else "user")
            put("content", c.getString(c.getColumnIndexOrThrow("content")) ?: "")
            put("quoteText", if (c.isNull(qIdx)) JSONObject.NULL else c.getString(qIdx))
            put("imagePath", if (c.isNull(imgIdx)) JSONObject.NULL else c.getString(imgIdx))
            put("sources", sources)
            put("evidence", evidence)
            put("usage", usage)
            put("createdAt", c.getLong(c.getColumnIndexOrThrow("created_at")))
        }
    }

    fun renameDocument(docId: String, rawTitle: String, owner: String = "document"): String {
        val trimmed = rawTitle.trim()
        if (trimmed.isEmpty()) throw IllegalArgumentException("文档标题不能为空")
        val title = trimmed.take(160)
        if (owner == "site") {
            val cv = ContentValues().apply { put("display_title", title) }
            if (writableDatabase.update("doc_sites", cv, "id = ?", arrayOf(docId)) == 0) {
                throw IllegalArgumentException("找不到文档。")
            }
            return title
        }
        val cv = ContentValues().apply {
            put("title", title)
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.update("documents", cv, "id = ?", arrayOf(docId))
        return title
    }

    fun readSiteCover(siteId: String, coverId: String): String? {
        readableDatabase.rawQuery(
            "SELECT png FROM site_covers WHERE site_id = ? AND id = ?",
            arrayOf(siteId, coverId)
        ).use { c ->
            if (!c.moveToFirst()) return null
            val bytes = c.getBlob(0) ?: return null
            return "data:image/png;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
        }
    }

    fun setSiteCover(siteId: String, png: ByteArray): String {
        val coverId = UUID.randomUUID().toString()
        val cv = ContentValues().apply {
            put("site_id", siteId)
            put("id", coverId)
            put("png", png)
        }
        writableDatabase.insertWithOnConflict("site_covers", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        return coverId
    }

    fun resetSiteCover(siteId: String) {
        writableDatabase.delete("site_covers", "site_id = ?", arrayOf(siteId))
    }

    private fun mapChatSession(c: Cursor): JSONObject {
        val archIdx = c.getColumnIndexOrThrow("archived_at")
        val throughIdx = c.getColumnIndexOrThrow("checkpoint_through_id")
        return JSONObject().apply {
            put("id", c.getString(c.getColumnIndexOrThrow("id")))
            val docIdIdx = c.getColumnIndexOrThrow("doc_id")
            put("docId", if (c.isNull(docIdIdx)) JSONObject.NULL else c.getString(docIdIdx))
            val siteIdIdx = c.getColumnIndex("site_id")
            put("siteId", if (siteIdIdx < 0 || c.isNull(siteIdIdx)) JSONObject.NULL else c.getString(siteIdIdx))
            put("documentVersion", c.getString(c.getColumnIndexOrThrow("document_version")) ?: "")
            put("title", c.getString(c.getColumnIndexOrThrow("title")) ?: "新对话")
            put("updatedAt", c.getLong(c.getColumnIndexOrThrow("updated_at")))
            put("archivedAt", if (c.isNull(archIdx)) JSONObject.NULL else c.getLong(archIdx))
            put("checkpoint", JSONObject().apply {
                put("summary", c.getString(c.getColumnIndexOrThrow("checkpoint_summary")) ?: "")
                put("throughId", if (c.isNull(throughIdx)) JSONObject.NULL else c.getString(throughIdx))
            })
        }
    }

    fun listChatSessions(targetId: String, owner: String = "document"): JSONArray {
        val arr = JSONArray()
        val column = if (owner == "site") "site_id" else "doc_id"
        readableDatabase.rawQuery(
            "SELECT * FROM chat_sessions WHERE $column = ? ORDER BY archived_at IS NOT NULL, updated_at DESC, rowid DESC",
            arrayOf(targetId)
        ).use { c -> while (c.moveToNext()) arr.put(mapChatSession(c)) }
        return arr
    }

    fun getChatSession(sessionId: String): JSONObject? {
        readableDatabase.rawQuery(
            "SELECT * FROM chat_sessions WHERE id = ?",
            arrayOf(sessionId)
        ).use { c ->
            return if (c.moveToFirst()) mapChatSession(c) else null
        }
    }

    fun createChatSession(targetId: String, title: String? = null, owner: String = "document"): JSONObject {
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val sessionTitle = title?.trim()?.takeIf { it.isNotEmpty() }?.take(28) ?: "新对话"
        val cv = ContentValues().apply {
            put("id", id)
            if (owner == "site") {
                var revision = 0
                readableDatabase.rawQuery("SELECT revision FROM doc_sites WHERE id = ?", arrayOf(targetId)).use { c ->
                    if (!c.moveToFirst()) throw IllegalArgumentException("找不到会话对应的文档站。")
                    revision = c.getInt(0)
                }
                putNull("doc_id")
                put("site_id", targetId)
                put("document_version", revision.toString())
            } else {
                var docVersion = ""
                readableDatabase.rawQuery("SELECT file_hash FROM documents WHERE id = ? AND site_id IS NULL", arrayOf(targetId)).use { c ->
                    if (!c.moveToFirst()) throw IllegalArgumentException("找不到会话对应的文档。")
                    if (!c.isNull(0)) docVersion = c.getString(0) ?: ""
                }
                put("doc_id", targetId)
                put("document_version", docVersion)
            }
            put("title", sessionTitle)
            put("checkpoint_summary", "")
            put("created_at", now)
            put("updated_at", now)
        }
        writableDatabase.insertOrThrow("chat_sessions", null, cv)
        return getChatSession(id) ?: throw IllegalStateException("会话创建失败")
    }

    fun setChatSessionArchived(sessionId: String, archived: Boolean) {
        val cv = ContentValues().apply {
            if (archived) put("archived_at", System.currentTimeMillis()) else putNull("archived_at")
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.update("chat_sessions", cv, "id = ?", arrayOf(sessionId))
    }

    fun deleteChatSession(sessionId: String) {
        val imgs = mutableListOf<String>()
        readableDatabase.rawQuery(
            "SELECT image_path FROM chat_messages WHERE session_id = ? AND image_path IS NOT NULL",
            arrayOf(sessionId)
        ).use { c -> while (c.moveToNext()) imgs.add(c.getString(0)) }
        writableDatabase.delete("chat_messages", "session_id = ?", arrayOf(sessionId))
        writableDatabase.delete("chat_sessions", "id = ?", arrayOf(sessionId))
        removeUnreferencedCaptures(imgs)
    }

    fun listChatMessages(sessionId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            """
            SELECT m.*, s.site_id AS session_site_id, d.title AS doc_title
            FROM chat_messages m
            JOIN chat_sessions s ON s.id = m.session_id
            LEFT JOIN documents d ON d.id = m.doc_id
            WHERE m.session_id = ? ORDER BY m.created_at ASC, m.rowid ASC
            """.trimIndent(),
            arrayOf(sessionId)
        ).use { c -> while (c.moveToNext()) arr.put(mapChat(c)) }
        return arr
    }

    fun listRecentChatMessages(sessionId: String, limit: Int = 40): JSONArray {
        val rows = mutableListOf<JSONObject>()
        readableDatabase.rawQuery(
            """
            SELECT m.*, s.site_id AS session_site_id, d.title AS doc_title
            FROM chat_messages m
            JOIN chat_sessions s ON s.id = m.session_id
            LEFT JOIN documents d ON d.id = m.doc_id
            WHERE m.session_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?
            """.trimIndent(),
            arrayOf(sessionId, limit.coerceIn(1, 200).toString())
        ).use { c -> while (c.moveToNext()) rows.add(mapChat(c)) }
        return JSONArray().apply { rows.asReversed().forEach { put(it) } }
    }

    fun addChatMessage(
        sessionId: String,
        docId: String?,
        role: String,
        content: String,
        quoteText: String?,
        imagePath: String?,
        sources: JSONArray?,
        evidence: JSONArray?,
        usage: JSONObject?
    ): JSONObject {
        val session = getChatSession(sessionId) ?: throw IllegalStateException("会话不存在或已删除")
        val targetDocId = docId ?: (session.opt("docId") as? String)
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val cv = ContentValues().apply {
            put("id", id)
            if (targetDocId == null) putNull("doc_id") else put("doc_id", targetDocId)
            put("session_id", sessionId)
            put("role", role)
            put("content", content)
            if (quoteText.isNullOrEmpty()) putNull("quote_text") else put("quote_text", quoteText)
            if (imagePath.isNullOrEmpty()) putNull("image_path") else put("image_path", imagePath)
            if (sources != null && sources.length() > 0) put("sources_json", sources.toString()) else putNull("sources_json")
            if (evidence != null && evidence.length() > 0) put("evidence_json", evidence.toString()) else putNull("evidence_json")
            if (usage != null) put("usage_json", usage.toString()) else putNull("usage_json")
            put("created_at", now)
        }
        writableDatabase.insertOrThrow("chat_messages", null, cv)

        val sessionCv = ContentValues().apply { put("updated_at", now) }
        if (session.optString("title", "") == "新对话" && role == "user") {
            val autoTitle = content.trim().take(28)
            if (autoTitle.isNotEmpty()) sessionCv.put("title", autoTitle)
        }
        writableDatabase.update("chat_sessions", sessionCv, "id = ?", arrayOf(sessionId))

        readableDatabase.rawQuery(
            """
            SELECT m.*, s.site_id AS session_site_id, d.title AS doc_title
            FROM chat_messages m
            JOIN chat_sessions s ON s.id = m.session_id
            LEFT JOIN documents d ON d.id = m.doc_id
            WHERE m.id = ?
            """.trimIndent(),
            arrayOf(id)
        ).use { c ->
            c.moveToFirst()
            return mapChat(c)
        }
    }

    fun addChatMessage(input: JSONObject): JSONObject {
        return addChatMessage(
            input.optString("sessionId", ""),
            if (input.isNull("docId")) null else input.optString("docId").ifBlank { null },
            input.optString("role", "user"),
            input.optString("content", ""),
            if (input.isNull("quoteText")) null else input.optString("quoteText"),
            if (input.isNull("imagePath")) null else input.optString("imagePath"),
            input.optJSONArray("sources"),
            input.optJSONArray("evidence"),
            input.optJSONObject("usage")
        )
    }

    fun getTutorReplay(sessionId: String): JSONObject? {
        readableDatabase.rawQuery(
            "SELECT payload FROM tutor_replays WHERE session_id = ?",
            arrayOf(sessionId)
        ).use { c ->
            if (!c.moveToFirst() || c.isNull(0)) return null
            val raw = c.getString(0) ?: return null
            return try { JSONObject(raw) } catch (_: Exception) { null }
        }
    }

    fun saveTutorReplay(sessionId: String, payload: JSONObject) {
        val cv = ContentValues().apply {
            put("session_id", sessionId)
            put("payload", payload.toString())
        }
        writableDatabase.insertWithOnConflict("tutor_replays", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun deleteTutorReplay(sessionId: String) {
        writableDatabase.delete("tutor_replays", "session_id = ?", arrayOf(sessionId))
    }

    fun getPdfIndexNextPage(docId: String): Int {
        readableDatabase.rawQuery(
            "SELECT next_page FROM pdf_index_progress WHERE doc_id = ?",
            arrayOf(docId)
        ).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 1
        }
    }

    fun appendPdfIndexBatch(docId: String, firstPage: Int, pages: JSONArray, totalPages: Int): Boolean {
        if (firstPage > 1 && getPdfIndexNextPage(docId) != firstPage) return false
        val db = writableDatabase
        val stmt = db.compileStatement(
            "INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content) VALUES (?, ?, ?, ?, ?, ?)"
        )
        val ftsStmt = if (ftsAvailable) db.compileStatement(
            "INSERT INTO doc_chunks_fts(docid, heading_path, content, cjk_bigrams) VALUES (?, ?, ?, ?)"
        ) else null
        db.beginTransaction()
        try {
            if (firstPage <= 1) {
                purgeChunkFts("doc_id = ? AND page_number IS NOT NULL", docId)
                db.delete("doc_chunks", "doc_id = ? AND page_number IS NOT NULL", arrayOf(docId))
            }
            var maxIndex = -1
            db.rawQuery(
                "SELECT MAX(chunk_index) FROM doc_chunks WHERE doc_id = ?",
                arrayOf(docId)
            ).use { c -> if (c.moveToFirst() && !c.isNull(0)) maxIndex = c.getInt(0) }
            var nextIndex = maxIndex + 1
            for (i in 0 until pages.length()) {
                val obj = pages.optJSONObject(i)
                val pageNumber: Long
                val content: String
                if (obj != null) {
                    pageNumber = if (obj.has("pageNumber") && !obj.isNull("pageNumber")) {
                        obj.getLong("pageNumber")
                    } else {
                        (firstPage + i).toLong()
                    }
                    content = obj.optString("content", "").trim()
                } else {
                    pageNumber = (firstPage + i).toLong()
                    content = pages.optString(i, "").trim()
                }
                if (content.isNotEmpty()) {
                    stmt.clearBindings()
                    stmt.bindString(1, UUID.randomUUID().toString())
                    stmt.bindString(2, docId)
                    stmt.bindLong(3, nextIndex.toLong())
                    stmt.bindLong(4, pageNumber)
                    val heading = "第 $pageNumber 页"
                    stmt.bindString(5, heading)
                    stmt.bindString(6, content)
                    val rowId = stmt.executeInsert()
                    indexChunkFts(ftsStmt, rowId, heading, content)
                    nextIndex += 1
                }
            }
            val nextPage = firstPage + pages.length()
            val pcv = ContentValues().apply {
                put("doc_id", docId)
                put("next_page", nextPage)
                put("total_pages", totalPages)
            }
            db.insertWithOnConflict("pdf_index_progress", null, pcv, SQLiteDatabase.CONFLICT_REPLACE)
            db.setTransactionSuccessful()
            return true
        } finally {
            stmt.close()
            ftsStmt?.close()
            db.endTransaction()
        }
    }

    fun isPdfIndexComplete(docId: String): Boolean {
        readableDatabase.rawQuery(
            "SELECT next_page, total_pages FROM pdf_index_progress WHERE doc_id = ?",
            arrayOf(docId)
        ).use { c ->
            if (!c.moveToFirst()) return true
            val nextPage = c.getInt(0)
            val totalPages = c.getInt(1)
            return totalPages > 0 && nextPage > totalPages
        }
    }

    fun getPdfOutlineContext(docId: String): JSONObject {
        val chunks = getChunks(docId)
        var totalChars = 0
        for (i in 0 until chunks.length()) {
            totalChars += chunks.getJSONObject(i).optString("content", "").length
        }
        val complete = isPdfIndexComplete(docId)
        if (complete && chunks.length() <= 120 && totalChars <= 24000) {
            return JSONObject().apply {
                put("chunks", chunks)
                put("allowFullText", true)
            }
        }
        val sampled = JSONArray()
        val total = chunks.length()
        if (total > 0) {
            val take = minOf(total, 14)
            val seen = LinkedHashSet<Int>()
            for (i in 0 until take) {
                val idx = if (take == 1) 0 else Math.round(i * (total - 1).toDouble() / (take - 1)).toInt()
                if (!seen.add(idx)) continue
                val orig = chunks.getJSONObject(idx)
                val copy = JSONObject(orig.toString())
                copy.put("content", orig.optString("content", "").take(1800))
                sampled.put(copy)
            }
        }
        return JSONObject().apply {
            put("chunks", sampled)
            put("allowFullText", false)
        }
    }

    fun clearChatMessages(docId: String) {
        val imgs = mutableListOf<String>()
        readableDatabase.rawQuery(
            "SELECT DISTINCT image_path FROM chat_messages WHERE doc_id = ? AND image_path IS NOT NULL",
            arrayOf(docId)
        ).use { c -> while (c.moveToNext()) imgs.add(c.getString(0)) }
        writableDatabase.delete("chat_messages", "doc_id = ?", arrayOf(docId))
        removeUnreferencedCaptures(imgs)
    }

    // ---------- DocSite ----------

    data class SiteCleanup(val pageFiles: List<File>, val assetsDir: File?, val captures: List<File>)

    private data class SiteQueryTokens(val nonCjk: List<String>, val cjk: List<String>)

    private fun buildCjkBigrams(text: String): List<String> {
        val out = mutableListOf<String>()
        for (m in CJK_RUN.findAll(text)) {
            val seg = m.value
            for (i in 0 until seg.length - 1) out.add(seg.substring(i, i + 2))
        }
        return out
    }

    private fun tokenizeSiteQuery(query: String, maxLen: Int): SiteQueryTokens {
        val trimmed = query.trim().take(maxLen)
        if (trimmed.isEmpty()) return SiteQueryTokens(emptyList(), emptyList())
        val nonCjk = NON_CJK_TOKEN.findAll(CJK_RUN.replace(trimmed, " "))
            .map { it.value }
            .filter { it.length >= 2 }
            .distinct()
            .toList()
        return SiteQueryTokens(nonCjk, buildCjkBigrams(trimmed).distinct())
    }

    private fun scopedSitePageId(siteId: String, path: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest("$siteId\u0000$path".toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun siteAssetsDirName(siteId: String) = "site-$siteId-assets"

    private fun filesRelInside(rel: String): File? {
        val f = File(rootDir, rel)
        return if (isPathInsideDir(f, filesDir)) f else null
    }

    private fun siteRowToChunk(c: Cursor): JSONObject = JSONObject().apply {
        put("id", c.getString(0))
        put("docId", c.getString(1))
        put("chunkIndex", c.getInt(2))
        put("pageNumber", if (c.isNull(3)) JSONObject.NULL else c.getInt(3))
        put("headingPath", if (c.isNull(4)) JSONObject.NULL else c.getString(4))
        put("content", c.getString(5) ?: "")
        put("docTitle", c.getString(6) ?: "")
    }

    fun siteExists(siteId: String): Boolean =
        readableDatabase.rawQuery("SELECT 1 FROM doc_sites WHERE id = ?", arrayOf(siteId)).use { it.moveToFirst() }

    fun isSiteLazyAssets(siteId: String): Boolean =
        readableDatabase.rawQuery("SELECT lazy_assets FROM doc_sites WHERE id = ?", arrayOf(siteId)).use {
            it.moveToFirst() && it.getInt(0) == 1
        }

    fun listDocSites(siteId: String? = null): JSONArray {
        val arr = JSONArray()
        val where = if (siteId == null) "" else "WHERE s.id = ?"
        readableDatabase.rawQuery(
            """
            SELECT s.id, COALESCE(s.display_title, s.title) AS title, s.revision,
                   s.is_favorite AS isFavorite, c.id AS coverId, MIN(d.created_at) AS createdAt,
                   COUNT(d.id) AS pageCount, COUNT(d.file_path) AS readyCount, MAX(d.last_opened_at) AS lastOpenedAt,
                   COUNT(CASE WHEN d.reading_percent = 100 THEN 1 END) AS readPages,
                   (SELECT COUNT(*) FROM site_assets a WHERE a.site_id = s.id AND a.cached = 0) AS pendingAssetCount,
                   (SELECT p.id FROM documents p WHERE p.site_id = s.id AND NOT p.source_removed AND p.file_path IS NOT NULL
                    ORDER BY p.last_opened_at DESC, (p.site_path = 'index.html') DESC, p.nav_order, p.id LIMIT 1) AS openPageId,
                   (SELECT p.title FROM documents p WHERE p.site_id = s.id AND NOT p.source_removed AND p.file_path IS NOT NULL
                    ORDER BY p.last_opened_at DESC, (p.site_path = 'index.html') DESC, p.nav_order, p.id LIMIT 1) AS openPageTitle
            FROM doc_sites s
            LEFT JOIN documents d ON d.site_id = s.id AND NOT d.source_removed
            LEFT JOIN site_covers c ON c.site_id = s.id
            $where
            GROUP BY s.id
            ORDER BY title, s.id
            """.trimIndent(),
            if (siteId == null) emptyArray() else arrayOf(siteId)
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().apply {
                    put("id", c.getString(0))
                    put("title", c.getString(1) ?: "")
                    put("format", "html")
                    put("revision", c.getInt(2))
                    put("isFavorite", c.getInt(3) == 1)
                    put("coverId", if (c.isNull(4)) JSONObject.NULL else c.getString(4))
                    put("createdAt", if (c.isNull(5)) JSONObject.NULL else c.getLong(5))
                    put("pageCount", c.getInt(6))
                    put("readyCount", c.getInt(7))
                    put("lastOpenedAt", if (c.isNull(8)) JSONObject.NULL else c.getLong(8))
                    put("readPages", c.getInt(9))
                    put("pendingAssetCount", c.getInt(10))
                    put("openPageId", if (c.isNull(11)) JSONObject.NULL else c.getString(11))
                    put("openPageTitle", if (c.isNull(12)) JSONObject.NULL else c.getString(12))
                })
            }
        }
        return arr
    }

    fun getDocSite(siteId: String): JSONObject? {
        val rows = listDocSites(siteId)
        return if (rows.length() == 0) null else rows.getJSONObject(0)
    }

    fun listSitePages(siteId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT id, site_path, title, file_path IS NOT NULL FROM documents WHERE site_id = ? AND NOT source_removed ORDER BY nav_order",
            arrayOf(siteId)
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().apply {
                    put("id", c.getString(0))
                    put("path", c.getString(1) ?: "")
                    put("title", c.getString(2) ?: "")
                    put("ready", c.getInt(3) == 1)
                })
            }
        }
        return arr
    }

    fun siteNavChildren(siteId: String, parent: Int?): JSONArray {
        val arr = JSONArray()
        val parentClause = if (parent == null) "n.parent_key IS NULL" else "n.parent_key = ?"
        val args = if (parent == null) arrayOf(siteId) else arrayOf(siteId, parent.toString())
        readableDatabase.rawQuery(
            """
            SELECT n.node_key, COALESCE(n.title, d.title), n.doc_id, n.fragment, d.file_path IS NOT NULL,
                   EXISTS(SELECT 1 FROM site_nav_nodes c WHERE c.site_id = n.site_id AND c.parent_key = n.node_key)
            FROM site_nav_nodes n LEFT JOIN documents d ON d.id = n.doc_id
            WHERE n.site_id = ? AND $parentClause
            ORDER BY CASE WHEN n.title IS NULL THEN d.nav_order ELSE n.node_key END
            """.trimIndent(),
            args
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().apply {
                    put("key", c.getInt(0))
                    put("title", c.getString(1) ?: "")
                    put("docId", if (c.isNull(2)) JSONObject.NULL else c.getString(2))
                    put("fragment", c.getString(3) ?: "")
                    put("ready", c.getInt(4) == 1)
                    put("children", c.getInt(5) == 1)
                })
            }
        }
        return arr
    }

    fun siteNavTrail(siteId: String, docId: String, fragment: String): List<Int> {
        val keys = mutableListOf<Int>()
        readableDatabase.rawQuery(
            """
            WITH RECURSIVE target AS (
              SELECT node_key, parent_key FROM site_nav_nodes WHERE site_id = ? AND doc_id = ? AND fragment IN (?, '')
              ORDER BY (fragment = ?) DESC, node_key LIMIT 1
            ), trail(k, p, depth) AS (
              SELECT node_key, parent_key, 0 FROM target
              UNION ALL
              SELECT n.node_key, n.parent_key, t.depth + 1 FROM trail t JOIN site_nav_nodes n ON n.site_id = ? AND n.node_key = t.p
            )
            SELECT k FROM trail ORDER BY depth DESC
            """.trimIndent(),
            arrayOf(siteId, docId, fragment, fragment, siteId)
        ).use { c -> while (c.moveToNext()) keys.add(c.getInt(0)) }
        return keys
    }

    fun getSiteBreadcrumb(siteId: String, docId: String): List<String> {
        val keys = siteNavTrail(siteId, docId, "")
        if (keys.isEmpty()) return emptyList()
        val titles = mutableListOf<String>()
        for (k in keys) {
            readableDatabase.rawQuery(
                """
                SELECT COALESCE(n.title, d.title) FROM site_nav_nodes n
                LEFT JOIN documents d ON d.id = n.doc_id
                WHERE n.site_id = ? AND n.node_key = ?
                """.trimIndent(),
                arrayOf(siteId, k.toString())
            ).use { c ->
                val title = if (c.moveToFirst() && !c.isNull(0)) c.getString(0).trim() else ""
                if (title.isNotEmpty()) titles.add(title)
            }
        }
        return titles
    }

    fun siteNavEntries(siteId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            """
            SELECT n.node_key, n.parent_key, n.title, d.site_path, n.fragment
            FROM site_nav_nodes n LEFT JOIN documents d ON d.id = n.doc_id
            WHERE n.site_id = ? ORDER BY n.node_key
            """.trimIndent(),
            arrayOf(siteId)
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().apply {
                    put("key", c.getInt(0))
                    put("parent", if (c.isNull(1)) JSONObject.NULL else c.getInt(1))
                    put("title", if (c.isNull(2)) JSONObject.NULL else c.getString(2))
                    put("path", if (c.isNull(3)) JSONObject.NULL else c.getString(3))
                    put("fragment", c.getString(4) ?: "")
                })
            }
        }
        return arr
    }

    fun siteNeighbors(docId: String): JSONObject {
        fun neighbor(prev: Boolean): Any {
            readableDatabase.rawQuery(
                """
                SELECT d.id, d.title FROM documents p JOIN documents d ON d.site_id = p.site_id
                WHERE p.id = ? AND NOT p.source_removed AND NOT d.source_removed AND d.file_path IS NOT NULL
                  AND d.nav_order ${if (prev) "<" else ">"} p.nav_order
                ORDER BY d.nav_order ${if (prev) "DESC" else "ASC"} LIMIT 1
                """.trimIndent(),
                arrayOf(docId)
            ).use { c ->
                if (!c.moveToFirst()) return JSONObject.NULL
                return JSONObject().put("id", c.getString(0)).put("title", c.getString(1) ?: "")
            }
        }
        return JSONObject().put("previous", neighbor(true)).put("next", neighbor(false))
    }

    fun siteSnapshot(siteId: String): JSONObject {
        val site = readableDatabase.rawQuery(
            "SELECT source_root, profile_id, scope_key, title, revision FROM doc_sites WHERE id = ?",
            arrayOf(siteId)
        ).use { c ->
            if (!c.moveToFirst()) throw IllegalArgumentException("文档站不存在")
            JSONObject()
                .put("root", c.getString(0))
                .put("profile", c.getString(1))
                .put("scope", if (c.isNull(2)) JSONObject.NULL else c.getString(2))
                .put("title", c.getString(3) ?: "")
                .put("revision", c.getInt(4))
        }
        val pages = JSONArray()
        readableDatabase.rawQuery(
            """
            SELECT id, site_path, file_path, file_hash, title, nav_order, site_inputs, source_removed
            FROM documents WHERE site_id = ? ORDER BY nav_order
            """.trimIndent(),
            arrayOf(siteId)
        ).use { c ->
            while (c.moveToNext()) {
                pages.put(JSONObject().apply {
                    put("id", c.getString(0))
                    put("path", c.getString(1) ?: "")
                    put("filePath", if (c.isNull(2)) JSONObject.NULL else c.getString(2))
                    put("hash", if (c.isNull(3)) JSONObject.NULL else c.getString(3))
                    put("title", c.getString(4) ?: "")
                    put("order", c.getInt(5))
                    put("inputs", if (c.isNull(6)) JSONObject.NULL else c.getString(6))
                    put("removed", c.getInt(7))
                })
            }
        }
        return site.put("pages", pages)
    }

    fun getSiteDeleteSummary(siteId: String): JSONObject {
        readableDatabase.rawQuery(
            """
            SELECT (SELECT COUNT(file_path) FROM documents WHERE site_id = ?) AS pages,
                   (SELECT COUNT(*) FROM notes WHERE doc_id IN (SELECT id FROM documents WHERE site_id = ?)) AS notes,
                   (SELECT COUNT(*) FROM chat_sessions WHERE site_id = ? OR doc_id IN (SELECT id FROM documents WHERE site_id = ?)) AS sessions
            """.trimIndent(),
            arrayOf(siteId, siteId, siteId, siteId)
        ).use { c ->
            c.moveToFirst()
            return JSONObject().put("pages", c.getInt(0)).put("notes", c.getInt(1)).put("sessions", c.getInt(2))
        }
    }

    private fun writeSiteNavigationIn(siteId: String, positions: JSONArray) {
        writableDatabase.statement("UPDATE documents SET nav_order = ? WHERE site_id = ? AND site_path = ?") {
            for (i in 0 until positions.length()) {
                val p = positions.getJSONObject(i)
                clearBindings()
                bindLong(1, p.getLong("order"))
                bindString(2, siteId)
                bindString(3, p.getString("path"))
                executeUpdateDelete()
            }
        }
    }

    private fun replaceSiteNavIn(siteId: String, entries: JSONArray) {
        val byPath = HashMap<String, String>()
        writableDatabase.rawQuery(
            "SELECT id, site_path FROM documents WHERE site_id = ? AND NOT source_removed", arrayOf(siteId)
        ).use { c -> while (c.moveToNext()) byPath[c.getString(1)] = c.getString(0) }
        writableDatabase.delete("site_nav_nodes", "site_id = ?", arrayOf(siteId))
        for (i in 0 until entries.length()) {
            val e = entries.getJSONObject(i)
            val path = if (e.isNull("path")) null else e.getString("path")
            val cv = ContentValues().apply {
                put("site_id", siteId)
                put("node_key", e.getInt("key"))
                if (e.isNull("parent")) putNull("parent_key") else put("parent_key", e.getInt("parent"))
                if (e.isNull("title")) putNull("title") else put("title", e.getString("title"))
                put("doc_id", path?.let { byPath[it] })
                put("fragment", e.optString("fragment", ""))
            }
            writableDatabase.insertOrThrow("site_nav_nodes", null, cv)
        }
    }

    fun setInitialNavigation(siteId: String, positions: JSONArray, entries: JSONArray?) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            writeSiteNavigationIn(siteId, positions)
            if (entries != null) replaceSiteNavIn(siteId, entries)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun beginSite(
        root: String,
        title: String,
        profile: String,
        pages: JSONArray,
        entries: JSONArray,
        scope: String?,
        lazyAssets: Boolean,
        scoped: Boolean
    ): String {
        readableDatabase.rawQuery(
            "SELECT id, profile_id, scope_key FROM doc_sites WHERE source_root = ?",
            arrayOf(root)
        ).use { c ->
            if (c.moveToFirst()) {
                val existingScope = if (c.isNull(2)) null else c.getString(2)
                if (c.getString(1) != profile || existingScope != scope) {
                    throw IllegalArgumentException("文档首页的语言、版本或站点类型已变化")
                }
                return c.getString(0)
            }
        }
        val siteId = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.insertOrThrow("doc_sites", null, ContentValues().apply {
                put("id", siteId)
                put("title", title)
                put("profile_id", profile)
                put("source_root", root)
                if (scope == null) putNull("scope_key") else put("scope_key", scope)
                put("lazy_assets", if (lazyAssets) 1 else 0)
            })
            for (i in 0 until pages.length()) {
                val p = pages.getJSONObject(i)
                val path = p.getString("path")
                val pageId = if (scoped) scopedSitePageId(siteId, path) else UUID.randomUUID().toString()
                db.insertOrThrow("documents", null, ContentValues().apply {
                    put("id", pageId)
                    put("site_id", siteId)
                    put("site_path", path)
                    put("nav_order", i)
                    put("title", p.getString("title"))
                    put("format", "html")
                    put("created_at", now)
                    put("updated_at", now)
                })
            }
            replaceSiteNavIn(siteId, entries)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return siteId
    }

    fun discardPendingSitePage(siteId: String, docId: String) {
        purgeChunkFts("doc_id = ?", docId)
        writableDatabase.delete("documents", "site_id = ? AND id = ? AND file_path IS NULL", arrayOf(siteId, docId))
    }

    private fun registerSiteAssetsIn(siteId: String, assets: JSONArray) {
        for (i in 0 until assets.length()) {
            val a = assets.getJSONObject(i)
            val stored = a.getString("stored")
            val remote = a.getString("remoteUrl")
            val kind = a.getString("kind")
            val updated = writableDatabase.statement(
                """
                UPDATE site_assets SET remote_url = ?, kind = ?,
                  cached = CASE WHEN cached = 2 THEN 0 ELSE cached END
                WHERE site_id = ? AND stored = ?
                """.trimIndent()
            ) {
                bindString(1, remote)
                bindString(2, kind)
                bindString(3, siteId)
                bindString(4, stored)
                executeUpdateDelete()
            }
            if (updated == 0) {
                writableDatabase.insertOrThrow("site_assets", null, ContentValues().apply {
                    put("site_id", siteId)
                    put("stored", stored)
                    put("remote_url", remote)
                    put("kind", kind)
                })
            }
        }
    }

    fun registerSiteAssets(siteId: String, assets: JSONArray) {
        if (assets.length() == 0) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            registerSiteAssetsIn(siteId, assets)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun getSiteAsset(siteId: String, stored: String): JSONObject? {
        readableDatabase.rawQuery(
            """
            SELECT a.site_id, a.stored, a.remote_url, a.kind, a.mime, a.stamp, a.cached, s.source_root
            FROM site_assets a JOIN doc_sites s ON s.id = a.site_id WHERE a.site_id = ? AND a.stored = ?
            """.trimIndent(),
            arrayOf(siteId, stored)
        ).use { c ->
            if (!c.moveToFirst()) return null
            return JSONObject().apply {
                put("siteId", c.getString(0))
                put("stored", c.getString(1))
                put("remoteUrl", c.getString(2))
                put("kind", c.getString(3))
                put("mime", if (c.isNull(4)) JSONObject.NULL else c.getString(4))
                put("stamp", if (c.isNull(5)) JSONObject.NULL else c.getString(5))
                put("cached", c.getInt(6))
                put("siteRoot", c.getString(7))
            }
        }
    }

    fun listPendingSiteAssets(siteId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            """
            SELECT a.stored, a.remote_url, a.kind, s.source_root
            FROM site_assets a JOIN doc_sites s ON s.id = a.site_id WHERE a.site_id = ? AND a.cached = 0
            """.trimIndent(),
            arrayOf(siteId)
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().apply {
                    put("stored", c.getString(0))
                    put("remoteUrl", c.getString(1))
                    put("kind", c.getString(2))
                    put("siteRoot", c.getString(3))
                })
            }
        }
        return arr
    }

    fun markSiteAssetCached(siteId: String, stored: String, mime: String, stamp: String): Boolean {
        val cv = ContentValues().apply {
            put("cached", 1)
            put("mime", mime)
            put("stamp", stamp)
        }
        return writableDatabase.update("site_assets", cv, "site_id = ? AND stored = ?", arrayOf(siteId, stored)) > 0
    }

    fun markSiteAssetUnavailable(siteId: String, stored: String): Boolean {
        val cv = ContentValues().apply { put("cached", 2) }
        return writableDatabase.update("site_assets", cv, "site_id = ? AND stored = ?", arrayOf(siteId, stored)) > 0
    }

    fun pruneSiteAssets(siteId: String, liveStored: Set<String>) {
        val stored = mutableListOf<String>()
        readableDatabase.rawQuery("SELECT stored FROM site_assets WHERE site_id = ?", arrayOf(siteId)).use { c ->
            while (c.moveToNext()) stored.add(c.getString(0))
        }
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (s in stored) {
                if (!liveStored.contains(s)) db.delete("site_assets", "site_id = ? AND stored = ?", arrayOf(siteId, s))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun hasSiteAssetFile(assetDir: String, stored: String): Boolean {
        val f = File(filesDir, "$assetDir/$stored")
        return isPathInsideDir(f, filesDir) && f.isFile
    }

    fun writeDirectSiteAsset(assetDir: String, stored: String, bytes: ByteArray) {
        val dest = File(filesDir, "$assetDir/$stored")
        if (!isPathInsideDir(dest, filesDir)) throw IllegalArgumentException("非法的资源路径")
        if (dest.exists()) return
        dest.parentFile?.mkdirs()
        val temp = File(dest.parentFile, "$stored.${UUID.randomUUID()}.tmp")
        try {
            temp.writeBytes(bytes)
            if (!dest.exists()) temp.renameTo(dest)
        } finally {
            if (temp.exists()) temp.delete()
        }
    }

    fun siteAssetRefs(siteId: String, page: JSONObject): List<String> {
        val prefix = "files/${siteAssetsDirName(siteId)}/"
        if (!page.isNull("inputs")) {
            val assets = JSONObject(page.getString("inputs")).optJSONObject("assets") ?: return emptyList()
            val refs = mutableListOf<String>()
            assets.keys().forEach { key -> refs.add(prefix + assets.getJSONObject(key).getString("stored")) }
            return refs
        }
        if (page.isNull("filePath")) return emptyList()
        val file = File(rootDir, page.getString("filePath"))
        if (!file.isFile) return emptyList()
        return SITE_ASSET_REF.findAll(file.readText(Charsets.UTF_8))
            .map { it.groupValues[1] }
            .filter { it.startsWith(prefix) }
            .toList()
    }

    private fun publishSitePageRowIn(siteId: String, docId: String, filePath: String?, fileHash: String?, title: String, inputsJson: String, now: Long) {
        val updated = writableDatabase.statement(
            """
            UPDATE documents SET file_path = ?, file_hash = ?, title = ?, site_inputs = ?, updated_at = ?
            WHERE id = ? AND site_id = ? AND file_path IS NULL
            """.trimIndent()
        ) {
            if (filePath == null) bindNull(1) else bindString(1, filePath)
            if (fileHash == null) bindNull(2) else bindString(2, fileHash)
            bindString(3, title)
            bindString(4, inputsJson)
            bindLong(5, now)
            bindString(6, docId)
            bindString(7, siteId)
            executeUpdateDelete()
        }
        if (updated != 1) throw IllegalStateException("页面已导入或不存在")
    }

    fun publishInitialPage(
        siteId: String,
        docId: String,
        html: String,
        hash: String,
        chunks: JSONArray,
        title: String,
        inputsJson: String,
        lazyEntries: JSONArray
    ) {
        val rel = "files/$docId.html"
        val dest = File(rootDir, rel)
        val temp = File(filesDir, "$docId.html.${UUID.randomUUID()}.tmp")
        var moved = false
        try {
            temp.writeText(html, Charsets.UTF_8)
            if (!dest.parentFile!!.isDirectory) dest.parentFile!!.mkdirs()
            if (!temp.renameTo(dest)) throw IllegalStateException("无法写入页面文件")
            moved = true
            val db = writableDatabase
            db.beginTransaction()
            try {
                if (lazyEntries.length() > 0) registerSiteAssetsIn(siteId, lazyEntries)
                publishSitePageRowIn(siteId, docId, rel, hash, title, inputsJson, System.currentTimeMillis())
                replaceChunksIn(docId, chunks)
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        } finally {
            if (!moved && temp.exists()) temp.delete()
        }
    }

    private fun stageDirFor(stageId: String): File? =
        filesDir.listFiles { f -> f.isDirectory && f.name.startsWith(".site-stage-") && f.name.endsWith("-$stageId") }?.firstOrNull()

    private fun requireStageDir(stageId: String): File =
        stageDirFor(stageId) ?: throw IllegalStateException("发布暂存已失效，请重新同步")

    fun startSiteStage(siteId: String): String {
        val stageId = UUID.randomUUID().toString()
        File(filesDir, ".site-stage-$siteId-$stageId").mkdirs()
        return stageId
    }

    fun stageWriteAsset(stageId: String, stored: String, bytes: ByteArray) {
        val file = File(requireStageDir(stageId), stored)
        if (!file.exists()) file.writeBytes(bytes)
    }

    fun stageWritePage(stageId: String, docId: String, hash: String, html: String, chunksJson: String): String {
        val dir = requireStageDir(stageId)
        val name = "$docId-$hash.html"
        File(dir, name).writeText(html, Charsets.UTF_8)
        File(dir, "$docId.chunks.json").writeText(chunksJson, Charsets.UTF_8)
        return name
    }

    // Journal first, then moves, then one DB transaction. finishSiteStage removes any leftovers if a step fails.
    fun commitSiteStage(
        stageId: String,
        siteId: String,
        revision: Int,
        title: String,
        changesJson: String,
        missingJson: String,
        navJson: String,
        entriesJson: String?,
        targetsJson: String,
        retiredJson: String,
        lazyRegistrationsJson: String,
        pruneLazy: Boolean
    ) {
        val dir = requireStageDir(stageId)
        try {
            val changes = JSONArray(changesJson)
            val missing = JSONArray(missingJson)
            val nav = JSONArray(navJson)
            val entries = entriesJson?.let { JSONArray(it) }
            val targets = JSONArray(targetsJson)
            val retired = JSONArray(retiredJson)
            val lazyRegs = JSONArray(lazyRegistrationsJson)

            val moves = mutableListOf<Pair<File, File>>()
            val candidates = mutableListOf<String>()
            for (i in 0 until targets.length()) {
                val t = targets.getJSONObject(i)
                val destRel = t.getString("dest")
                val dest = filesRelInside(destRel) ?: throw IllegalStateException("归档路径无效")
                if (!dest.exists()) {
                    candidates.add(destRel)
                    moves.add(File(dir, t.getString("from")) to dest)
                }
            }
            val retiredRels = (0 until retired.length()).map { retired.getString(it) }
            val journal = JSONObject()
                .put("siteId", siteId)
                .put("candidates", JSONArray(candidates))
                .put("retired", JSONArray(retiredRels))
            File(dir, "journal.tmp").writeText(journal.toString(), Charsets.UTF_8)
            if (!File(dir, "journal.tmp").renameTo(File(dir, "journal.json"))) {
                throw IllegalStateException("无法写入发布日志")
            }
            for ((src, dest) in moves) {
                dest.parentFile?.mkdirs()
                if (!src.renameTo(dest)) {
                    src.copyTo(dest, overwrite = false)
                    src.delete()
                }
            }

            val db = writableDatabase
            db.beginTransaction()
            try {
                val bumped = db.statement("UPDATE doc_sites SET title = ?, revision = revision + 1 WHERE id = ? AND revision = ?") {
                    bindString(1, title)
                    bindString(2, siteId)
                    bindLong(3, revision.toLong())
                    executeUpdateDelete()
                }
                if (bumped == 0) throw IllegalStateException("站点版本已变化，请重新同步")
                val now = System.currentTimeMillis()
                for (i in 0 until changes.length()) {
                    val change = changes.getJSONObject(i)
                    val docId = change.getString("id")
                    val content = change.optJSONObject("content")
                    val filePath = content?.getString("filePath")
                    val hash = content?.getString("hash")
                    upsertSitePageRowIn(siteId, change, filePath, hash, now)
                    if (content != null) {
                        val chunksText = File(dir, "$docId.chunks.json").readText(Charsets.UTF_8)
                        replaceChunksIn(docId, JSONArray(chunksText))
                    }
                }
                writeSiteNavigationIn(siteId, nav)
                if (entries != null) replaceSiteNavIn(siteId, entries)
                for (i in 0 until missing.length()) {
                    val docId = missing.getString(i)
                    val hasRefs = writableDatabase.rawQuery(
                        "SELECT EXISTS(SELECT 1 FROM notes WHERE doc_id = ?) OR EXISTS(SELECT 1 FROM chat_sessions WHERE doc_id = ?)",
                        arrayOf(docId, docId)
                    ).use { c -> c.moveToFirst() && c.getInt(0) == 1 }
                    if (hasRefs) {
                        db.update("documents", ContentValues().apply { put("source_removed", 1) }, "id = ? AND site_id = ?", arrayOf(docId, siteId))
                    } else {
                        purgeChunkFts("doc_id = ?", docId)
                        db.delete("documents", "id = ? AND site_id = ?", arrayOf(docId, siteId))
                    }
                }
                if (lazyRegs.length() > 0) registerSiteAssetsIn(siteId, lazyRegs)
                if (pruneLazy) {
                    val live = siteLazyStored(siteId)
                    val stored = mutableListOf<String>()
                    readableDatabase.rawQuery("SELECT stored FROM site_assets WHERE site_id = ?", arrayOf(siteId)).use { c ->
                        while (c.moveToNext()) stored.add(c.getString(0))
                    }
                    for (s in stored) if (!live.contains(s)) db.delete("site_assets", "site_id = ? AND stored = ?", arrayOf(siteId, s))
                }
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        } finally {
            finishSiteStage(dir)
        }
    }

    private fun upsertSitePageRowIn(siteId: String, change: JSONObject, filePath: String?, hash: String?, now: Long) {
        val id = change.getString("id")
        val updated = writableDatabase.statement(
            """
            UPDATE documents SET nav_order = ?, title = ?,
              file_path = COALESCE(?, file_path), file_hash = COALESCE(?, file_hash),
              site_inputs = ?, source_removed = 0, updated_at = ?
            WHERE id = ? AND site_id = ?
            """.trimIndent()
        ) {
            bindLong(1, change.getLong("order"))
            bindString(2, change.getString("title"))
            if (filePath == null) bindNull(3) else bindString(3, filePath)
            if (hash == null) bindNull(4) else bindString(4, hash)
            bindString(5, change.getJSONObject("inputs").toString())
            bindLong(6, now)
            bindString(7, id)
            bindString(8, siteId)
            executeUpdateDelete()
        }
        if (updated == 0) {
            writableDatabase.insertOrThrow("documents", null, ContentValues().apply {
                put("id", id)
                put("site_id", siteId)
                put("site_path", change.getString("path"))
                put("nav_order", change.getLong("order"))
                put("title", change.getString("title"))
                put("format", "html")
                if (filePath == null) putNull("file_path") else put("file_path", filePath)
                if (hash == null) putNull("file_hash") else put("file_hash", hash)
                put("site_inputs", change.getJSONObject("inputs").toString())
                put("updated_at", now)
                put("created_at", now)
            })
        }
    }

    private fun siteLazyStored(siteId: String): Set<String> {
        val live = HashSet<String>()
        readableDatabase.rawQuery("SELECT site_inputs FROM documents WHERE site_id = ? AND site_inputs IS NOT NULL", arrayOf(siteId)).use { c ->
            while (c.moveToNext()) {
                val assets = JSONObject(c.getString(0)).optJSONObject("assets") ?: continue
                assets.keys().forEach { key ->
                    val asset = assets.getJSONObject(key)
                    if (asset.optBoolean("lazy", false)) live.add(asset.getString("stored"))
                }
            }
        }
        return live
    }

    private fun liveSiteFiles(siteId: String): Set<String> {
        val live = HashSet<String>()
        val rows = mutableListOf<JSONObject>()
        readableDatabase.rawQuery("SELECT id, file_path, site_inputs FROM documents WHERE site_id = ?", arrayOf(siteId)).use { c ->
            while (c.moveToNext()) {
                rows.add(JSONObject()
                    .put("id", c.getString(0))
                    .put("filePath", if (c.isNull(1)) JSONObject.NULL else c.getString(1))
                    .put("inputs", if (c.isNull(2)) JSONObject.NULL else c.getString(2)))
            }
        }
        for (row in rows) {
            if (!row.isNull("filePath")) live.add(row.getString("filePath"))
            live.addAll(siteAssetRefs(siteId, row))
        }
        return live
    }

    // Journal-based cleanup: candidates and retired files that no page references are removed.
    private fun finishSiteStage(dir: File) {
        val journal = File(dir, "journal.json")
        if (journal.isFile) {
            val j = JSONObject(journal.readText(Charsets.UTF_8))
            val siteId = j.getString("siteId")
            val live = if (siteExists(siteId)) liveSiteFiles(siteId) else emptySet()
            val files = mutableSetOf<String>()
            j.getJSONArray("candidates").let { a -> for (i in 0 until a.length()) files.add(a.getString(i)) }
            j.getJSONArray("retired").let { a -> for (i in 0 until a.length()) files.add(a.getString(i)) }
            for (rel in files) {
                if (live.contains(rel)) continue
                val abs = filesRelInside(rel) ?: throw IllegalStateException("归档路径无效")
                abs.delete()
            }
        }
        dir.deleteRecursively()
    }

    fun abortSiteStage(stageId: String) {
        val dir = stageDirFor(stageId) ?: return
        finishSiteStage(dir)
    }

    fun recoverSiteStages() {
        val dirs = filesDir.listFiles { f -> f.isDirectory && f.name.startsWith(".site-stage-") } ?: return
        for (dir in dirs) {
            try {
                finishSiteStage(dir)
            } catch (_: Exception) {
                // Leave the directory for the next startup rather than blocking the others.
            }
        }
    }

    fun deleteSiteRecords(siteId: String): SiteCleanup {
        val pageFiles = mutableListOf<File>()
        readableDatabase.rawQuery("SELECT file_path FROM documents WHERE site_id = ? AND file_path IS NOT NULL", arrayOf(siteId)).use { c ->
            while (c.moveToNext()) filesRelInside(c.getString(0))?.let { pageFiles.add(it) }
        }
        val assets = File(filesDir, siteAssetsDirName(siteId))
        val assetsDir = if (isPathInsideDir(assets, filesDir)) assets else null

        val rawCaptures = mutableListOf<String>()
        readableDatabase.rawQuery(
            """
            SELECT image_path FROM notes WHERE doc_id IN (SELECT id FROM documents WHERE site_id = ?) AND image_path IS NOT NULL
            UNION SELECT image_path FROM chat_messages WHERE doc_id IN (SELECT id FROM documents WHERE site_id = ?) AND image_path IS NOT NULL
            UNION SELECT image_path FROM chat_messages WHERE session_id IN (SELECT id FROM chat_sessions WHERE site_id = ?) AND image_path IS NOT NULL
            """.trimIndent(),
            arrayOf(siteId, siteId, siteId)
        ).use { c -> while (c.moveToNext()) rawCaptures.add(c.getString(0)) }

        val db = writableDatabase
        db.beginTransaction()
        try {
            purgeChunkFts("doc_id IN (SELECT id FROM documents WHERE site_id = ?)", siteId)
            db.delete("site_nav_nodes", "site_id = ?", arrayOf(siteId))
            db.delete("site_assets", "site_id = ?", arrayOf(siteId))
            db.delete("shelf_group_items", "item_owner = ? AND item_id = ?", arrayOf("site", siteId))
            db.execSQL(
                """
                DELETE FROM chat_messages WHERE session_id IN (
                  SELECT id FROM chat_sessions WHERE site_id = ? OR doc_id IN (SELECT id FROM documents WHERE site_id = ?)
                )
                """.trimIndent(),
                arrayOf(siteId, siteId)
            )
            db.delete("doc_sites", "id = ?", arrayOf(siteId))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }

        val captures = mutableListOf<File>()
        for (rel in rawCaptures.distinct()) {
            if (rel.isBlank()) continue
            var stillUsed = false
            readableDatabase.rawQuery("SELECT 1 FROM notes WHERE image_path = ? LIMIT 1", arrayOf(rel)).use { if (it.moveToFirst()) stillUsed = true }
            if (!stillUsed) readableDatabase.rawQuery("SELECT 1 FROM chat_messages WHERE image_path = ? LIMIT 1", arrayOf(rel)).use { if (it.moveToFirst()) stillUsed = true }
            if (stillUsed) continue
            val abs = File(rootDir, rel)
            if (isPathInsideDir(abs, capturesDir)) captures.add(abs)
        }
        return SiteCleanup(pageFiles, assetsDir, captures)
    }

    fun cleanupSiteFiles(cleanup: SiteCleanup) {
        for (f in cleanup.pageFiles) f.delete()
        cleanup.assetsDir?.deleteRecursively()
        for (f in cleanup.captures) f.delete()
    }

    fun deleteSite(siteId: String) {
        cleanupSiteFiles(deleteSiteRecords(siteId))
    }

    // Shared by replaceChunks and the DocSite transactions. Callers own the transaction.
    private fun replaceChunksIn(docId: String, chunks: JSONArray) {
        purgeChunkFts("doc_id = ?", docId)
        writableDatabase.delete("doc_chunks", "doc_id = ?", arrayOf(docId))
        val stmt = writableDatabase.compileStatement(
            "INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content) VALUES (?, ?, ?, ?, ?, ?)"
        )
        val ftsStmt = if (ftsAvailable) writableDatabase.compileStatement(
            "INSERT INTO doc_chunks_fts(docid, heading_path, content, cjk_bigrams) VALUES (?, ?, ?, ?)"
        ) else null
        try {
            for (i in 0 until chunks.length()) {
                val item = chunks.getJSONObject(i)
                stmt.clearBindings()
                stmt.bindString(1, UUID.randomUUID().toString())
                stmt.bindString(2, docId)
                stmt.bindLong(3, item.optLong("chunkIndex", i.toLong()))
                if (item.isNull("pageNumber")) stmt.bindNull(4) else stmt.bindLong(4, item.getLong("pageNumber"))
                if (item.isNull("headingPath")) stmt.bindNull(5) else stmt.bindString(5, item.getString("headingPath"))
                val content = item.optString("content", "")
                stmt.bindString(6, content)
                val rowId = stmt.executeInsert()
                indexChunkFts(ftsStmt, rowId, if (item.isNull("headingPath")) null else item.getString("headingPath"), content)
            }
        } finally {
            stmt.close()
            ftsStmt?.close()
        }
    }

    private inline fun <T> SQLiteDatabase.statement(sql: String, block: SQLiteStatement.() -> T): T =
        compileStatement(sql).use { it.block() }

    fun searchSiteChunks(siteId: String, query: String, limit: Int = 6): JSONArray {
        val cap = limit.coerceIn(1, 20)
        val tokens = tokenizeSiteQuery(query, 240)
        val cjkReserve = minOf(tokens.cjk.size, 8)
        val nonCjkTake = minOf(tokens.nonCjk.size, 16 - cjkReserve)
        val terms = tokens.nonCjk.take(nonCjkTake) + tokens.cjk.take(16 - nonCjkTake)
        if (terms.isEmpty()) return JSONArray()

        val results = JSONArray()
        val seen = HashSet<String>()
        fun pushRow(row: JSONObject) {
            if (seen.add("${row.getString("docId")}:${row.getInt("chunkIndex")}")) results.put(row)
        }

        val titleTerms = (tokens.nonCjk.take(6) + tokens.cjk.take(8)).map { it.lowercase(Locale.ROOT) }.distinct()
        if (titleTerms.isNotEmpty()) {
            val score = titleTerms.joinToString(" + ") { "CASE WHEN instr(lower(d.title), ?) > 0 THEN 1 ELSE 0 END" }
            readableDatabase.rawQuery(
                """
                SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
                       substr(dc.content, 1, 2400) AS content, d.title AS doc_title, ($score) AS tscore
                FROM documents d JOIN doc_chunks dc ON dc.doc_id = d.id AND dc.chunk_index = 0
                WHERE d.site_id = ? AND d.source_removed = 0 AND d.file_path IS NOT NULL
                ORDER BY tscore DESC, length(d.title) ASC, d.nav_order ASC LIMIT 2
                """.trimIndent(),
                (titleTerms + siteId).toTypedArray()
            ).use { c ->
                while (c.moveToNext()) {
                    if (c.getInt(7) > 0) pushRow(siteRowToChunk(c))
                }
            }
        }

        val candidates = ftsSiteCandidates(siteId, terms) ?: likeSiteCandidates(siteId, terms)
        val lowerTerms = terms.map { it.lowercase(Locale.ROOT) }
        val scored = candidates.mapNotNull { row ->
            val heading = (if (row.isNull("headingPath")) "" else row.getString("headingPath")).lowercase(Locale.ROOT)
            val body = row.getString("content").lowercase(Locale.ROOT)
            val score = lowerTerms.sumOf { term -> (if (heading.contains(term)) 3 else 0) + (if (body.contains(term)) 1 else 0) }
            if (score > 0) score to row else null
        }.sortedByDescending { it.first }
        for ((_, row) in scored) {
            if (results.length() >= cap) break
            pushRow(row)
        }
        val out = JSONArray()
        for (i in 0 until minOf(results.length(), cap)) out.put(results.getJSONObject(i))
        return out
    }

    private fun ftsSiteCandidates(siteId: String, terms: List<String>): List<JSONObject>? {
        if (!ftsAvailable) return null
        val expr = terms.joinToString(" OR ") { "\"" + it.replace("\"", "") + "\"" }
        return try {
            val rows = mutableListOf<JSONObject>()
            readableDatabase.rawQuery(
                """
                SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
                       substr(dc.content, 1, 2400) AS content, d.title AS doc_title
                FROM doc_chunks_fts JOIN doc_chunks dc ON dc.rowid = doc_chunks_fts.docid JOIN documents d ON d.id = dc.doc_id
                WHERE doc_chunks_fts MATCH ? AND d.site_id = ? AND d.source_removed = 0 AND d.file_path IS NOT NULL
                LIMIT 200
                """.trimIndent(),
                arrayOf(expr, siteId)
            ).use { c -> while (c.moveToNext()) rows.add(siteRowToChunk(c)) }
            rows
        } catch (_: Exception) {
            null
        }
    }

    private fun likeSiteCandidates(siteId: String, terms: List<String>): List<JSONObject> {
        val clauses = terms.joinToString(" OR ") { "(dc.heading_path LIKE ? ESCAPE '\\' OR dc.content LIKE ? ESCAPE '\\')" }
        val args = mutableListOf<String>()
        for (t in terms) {
            val pattern = "%" + t.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            args.add(pattern)
            args.add(pattern)
        }
        args.add(siteId)
        val rows = mutableListOf<JSONObject>()
        readableDatabase.rawQuery(
            """
            SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
                   substr(dc.content, 1, 2400) AS content, d.title AS doc_title
            FROM doc_chunks dc JOIN documents d ON d.id = dc.doc_id
            WHERE ($clauses) AND d.site_id = ? AND d.source_removed = 0 AND d.file_path IS NOT NULL
            LIMIT 200
            """.trimIndent(),
            args.toTypedArray()
        ).use { c -> while (c.moveToNext()) rows.add(siteRowToChunk(c)) }
        return rows
    }

    fun getSiteTocSummary(siteId: String, query: String? = null): JSONObject {
        val topLevel = JSONArray()
        readableDatabase.rawQuery(
            "SELECT title FROM site_nav_nodes WHERE site_id = ? AND parent_key IS NULL ORDER BY node_key ASC LIMIT 18",
            arrayOf(siteId)
        ).use { c ->
            while (c.moveToNext()) {
                val t = (c.getString(0) ?: "").trim()
                if (t.isNotEmpty()) topLevel.put(t)
            }
        }
        val matched = JSONArray()
        val tokens = tokenizeSiteQuery(query ?: "", 180)
        val terms = (tokens.nonCjk.take(6).map { it.lowercase(Locale.ROOT) } + tokens.cjk.take(8)).distinct()
        if (terms.isNotEmpty()) {
            val score = terms.joinToString(" + ") { "CASE WHEN instr(lower(title), ?) > 0 THEN 1 ELSE 0 END" }
            val rows = mutableListOf<Triple<String, String, Int>>()
            readableDatabase.rawQuery(
                """
                SELECT id, title, ($score) AS score FROM documents
                WHERE site_id = ? AND source_removed = 0 AND file_path IS NOT NULL
                ORDER BY score DESC, length(title) ASC, nav_order ASC LIMIT 6
                """.trimIndent(),
                (terms + siteId).toTypedArray()
            ).use { c ->
                while (c.moveToNext()) rows.add(Triple(c.getString(0), c.getString(1) ?: "", c.getInt(2)))
            }
            for ((id, title, s) in rows) {
                if (s <= 0) continue
                val crumb = getSiteBreadcrumb(siteId, id)
                matched.put(JSONObject()
                    .put("docId", id)
                    .put("title", title)
                    .put("breadcrumb", if (crumb.isEmpty()) title else crumb.joinToString(" > ")))
            }
        }
        return JSONObject().put("topLevel", topLevel).put("matchedPages", matched)
    }

    fun getNeighborChunksWithTitles(docId: String, indices: Collection<Int>): JSONArray {
        val arr = JSONArray()
        val unique = indices.distinct()
        if (unique.isEmpty()) return arr
        val placeholders = unique.joinToString(",") { "?" }
        val args = arrayListOf(docId)
        args.addAll(unique.map { it.toString() })
        readableDatabase.rawQuery(
            """
            SELECT dc.id, dc.doc_id, dc.chunk_index, dc.page_number, dc.heading_path,
                   dc.content, d.title
            FROM doc_chunks dc JOIN documents d ON d.id = dc.doc_id
            WHERE dc.doc_id = ? AND dc.chunk_index IN ($placeholders)
            ORDER BY dc.chunk_index ASC
            """.trimIndent(),
            args.toTypedArray()
        ).use { c -> while (c.moveToNext()) arr.put(siteRowToChunk(c)) }
        return arr
    }
}

private val CJK_RUN = Regex("[\\u4e00-\\u9fff]+")
private val NON_CJK_TOKEN = Regex("[\\p{L}\\p{N}]+(?:[-_][\\p{L}\\p{N}]+)*")
private val SITE_ASSET_REF = Regex("src=\"moonbeam-asset://(files/[^\"/]+-assets/[a-f0-9]+\\.[a-z0-9]+)\"")
