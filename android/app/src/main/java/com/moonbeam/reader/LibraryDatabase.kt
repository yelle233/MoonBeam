package com.moonbeam.reader

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Calendar
import java.util.Locale
import java.util.UUID

class LibraryDatabase(
    context: Context,
    private val rootDir: File
) : SQLiteOpenHelper(context, File(rootDir, "library.db").absolutePath, null, 5) {

    val filesDir: File = File(rootDir, "files").apply { mkdirs() }
    val capturesDir: File = File(rootDir, "captures").apply { mkdirs() }

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.setForeignKeyConstraintsEnabled(true)
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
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
              updated_at INTEGER NOT NULL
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
            CREATE TABLE IF NOT EXISTS chat_messages (
              id TEXT PRIMARY KEY,
              doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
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
        createShelfTables(db)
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
            SELECT shelf_group_items.group_id, shelf_group_items.item_id
            FROM shelf_group_items
            WHERE shelf_group_items.item_owner = 'document'
              AND EXISTS (SELECT 1 FROM documents WHERE documents.id = shelf_group_items.item_id)
            ORDER BY shelf_group_items.added_at ASC
            """.trimIndent(),
            null
        ).use { c ->
            while (c.moveToNext()) {
                val item = JSONObject().put("id", c.getString(1)).put("owner", "document")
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
        if (owner != "document") throw IllegalArgumentException("移动端仅支持文档分组")
        val exists = readableDatabase.rawQuery("SELECT 1 FROM documents WHERE id = ?", arrayOf(itemId)).use { it.moveToFirst() }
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
            WHERE documents.id = ?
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
            WHERE file_hash = ? LIMIT 1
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
            return "data:image/png;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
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

    fun setDocumentFavorite(docId: String, isFavorite: Boolean) {
        val cv = ContentValues().apply { put("is_favorite", if (isFavorite) 1 else 0) }
        writableDatabase.update("documents", cv, "id = ?", arrayOf(docId))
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

    fun replaceChunks(docId: String, chunks: JSONArray) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("doc_chunks", "doc_id = ?", arrayOf(docId))
            val stmt = db.compileStatement(
                "INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content) VALUES (?, ?, ?, ?, ?, ?)"
            )
            for (i in 0 until chunks.length()) {
                val item = chunks.getJSONObject(i)
                stmt.clearBindings()
                stmt.bindString(1, UUID.randomUUID().toString())
                stmt.bindString(2, docId)
                stmt.bindLong(3, item.optLong("chunkIndex", i.toLong()))
                if (item.isNull("pageNumber")) stmt.bindNull(4) else stmt.bindLong(4, item.getLong("pageNumber"))
                if (item.isNull("headingPath")) stmt.bindNull(5) else stmt.bindString(5, item.getString("headingPath"))
                stmt.bindString(6, item.optString("content", ""))
                stmt.executeInsert()
            }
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
            put("docId", c.getString(c.getColumnIndexOrThrow("doc_id")))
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

    fun renameDocument(docId: String, rawTitle: String): String {
        val trimmed = rawTitle.trim()
        if (trimmed.isEmpty()) throw IllegalArgumentException("文档标题不能为空")
        val title = trimmed.take(160)
        val cv = ContentValues().apply {
            put("title", title)
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.update("documents", cv, "id = ?", arrayOf(docId))
        return title
    }

    private fun mapChatSession(c: Cursor): JSONObject {
        val archIdx = c.getColumnIndexOrThrow("archived_at")
        val throughIdx = c.getColumnIndexOrThrow("checkpoint_through_id")
        return JSONObject().apply {
            put("id", c.getString(c.getColumnIndexOrThrow("id")))
            put("docId", c.getString(c.getColumnIndexOrThrow("doc_id")))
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

    fun listChatSessions(docId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT * FROM chat_sessions WHERE doc_id = ? ORDER BY archived_at IS NOT NULL, updated_at DESC",
            arrayOf(docId)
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

    fun createChatSession(docId: String): JSONObject {
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        var docVersion = ""
        readableDatabase.rawQuery("SELECT file_hash FROM documents WHERE id = ?", arrayOf(docId)).use { c ->
            if (c.moveToFirst() && !c.isNull(0)) docVersion = c.getString(0) ?: ""
        }
        val cv = ContentValues().apply {
            put("id", id)
            put("doc_id", docId)
            put("document_version", docVersion)
            put("title", "新对话")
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
            "SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC",
            arrayOf(sessionId)
        ).use { c -> while (c.moveToNext()) arr.put(mapChat(c)) }
        return arr
    }

    fun addChatMessage(
        sessionId: String,
        docId: String,
        role: String,
        content: String,
        quoteText: String?,
        imagePath: String?,
        sources: JSONArray?,
        evidence: JSONArray?,
        usage: JSONObject?
    ): JSONObject {
        if (getChatSession(sessionId) == null) {
            throw IllegalStateException("会话不存在或已删除")
        }
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val cv = ContentValues().apply {
            put("id", id)
            put("doc_id", docId)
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
        val session = getChatSession(sessionId)
        if (session != null && session.optString("title", "") == "新对话" && role == "user") {
            val autoTitle = content.trim().take(28)
            if (autoTitle.isNotEmpty()) sessionCv.put("title", autoTitle)
        }
        writableDatabase.update("chat_sessions", sessionCv, "id = ?", arrayOf(sessionId))

        readableDatabase.rawQuery("SELECT * FROM chat_messages WHERE id = ?", arrayOf(id)).use { c ->
            c.moveToFirst()
            return mapChat(c)
        }
    }

    fun addChatMessage(input: JSONObject): JSONObject {
        return addChatMessage(
            input.optString("sessionId", ""),
            input.getString("docId"),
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
        db.beginTransaction()
        try {
            if (firstPage <= 1) {
                db.delete("doc_chunks", "doc_id = ? AND page_number IS NOT NULL", arrayOf(docId))
            }
            val stmt = db.compileStatement(
                "INSERT INTO doc_chunks (id, doc_id, chunk_index, page_number, heading_path, content) VALUES (?, ?, ?, ?, ?, ?)"
            )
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
                    stmt.bindString(5, "第 $pageNumber 页")
                    stmt.bindString(6, content)
                    stmt.executeInsert()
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
}
