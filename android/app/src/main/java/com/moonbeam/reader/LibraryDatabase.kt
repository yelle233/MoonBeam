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
) : SQLiteOpenHelper(context, File(rootDir, "library.db").absolutePath, null, 1) {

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
            CREATE TABLE IF NOT EXISTS chat_messages (
              id TEXT PRIMARY KEY,
              doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
              role TEXT NOT NULL,
              content TEXT NOT NULL,
              quote_text TEXT,
              image_path TEXT,
              sources_json TEXT,
              created_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_doc ON chat_messages(doc_id, created_at)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Schema v1 initial release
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
        return JSONObject().apply {
            put("id", c.getString(c.getColumnIndexOrThrow("id")))
            put("docId", c.getString(c.getColumnIndexOrThrow("doc_id")))
            put("role", if (c.getString(c.getColumnIndexOrThrow("role")) == "assistant") "assistant" else "user")
            put("content", c.getString(c.getColumnIndexOrThrow("content")) ?: "")
            put("quoteText", if (c.isNull(qIdx)) JSONObject.NULL else c.getString(qIdx))
            put("imagePath", if (c.isNull(imgIdx)) JSONObject.NULL else c.getString(imgIdx))
            put("sources", sources)
            put("createdAt", c.getLong(c.getColumnIndexOrThrow("created_at")))
        }
    }

    fun listChatMessages(docId: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT * FROM chat_messages WHERE doc_id = ? ORDER BY created_at ASC",
            arrayOf(docId)
        ).use { c -> while (c.moveToNext()) arr.put(mapChat(c)) }
        return arr
    }

    fun addChatMessage(input: JSONObject): JSONObject {
        val id = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val cv = ContentValues().apply {
            put("id", id)
            put("doc_id", input.getString("docId"))
            put("role", input.optString("role", "user"))
            put("content", input.optString("content", ""))
            if (input.isNull("quoteText")) putNull("quote_text") else put("quote_text", input.optString("quoteText"))
            if (input.isNull("imagePath")) putNull("image_path") else put("image_path", input.optString("imagePath"))
            val srcArr = input.optJSONArray("sources")
            if (srcArr != null && srcArr.length() > 0) put("sources_json", srcArr.toString()) else putNull("sources_json")
            put("created_at", now)
        }
        writableDatabase.insertOrThrow("chat_messages", null, cv)
        readableDatabase.rawQuery("SELECT * FROM chat_messages WHERE id = ?", arrayOf(id)).use { c ->
            c.moveToFirst()
            return mapChat(c)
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
