package com.pierrelebihan.eveng2ankibridge

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.IBinder
import androidx.documentfile.provider.DocumentFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class AnkiBridgeService : Service() {

    companion object {
        const val PORT = 8765
        const val PREFS_NAME = "even_g2_anki_bridge_prefs"
        const val PREF_MEDIA_TREE_URI = "media_tree_uri"
        private const val CHANNEL_ID = "even_g2_anki_bridge_channel"
        private const val NOTIF_ID = 1042

        val isRunning = AtomicBoolean(false)

        data class ControllerInputEvent(val seq: Long, val action: String, val detail: String)

        private val inputLock = Object()
        private val inputQueue = mutableListOf<ControllerInputEvent>()
        private var nextInputSeq = 1L

        @Volatile
        private var lastInputPollMs = 0L

        fun isInputClientActive(): Boolean {
            return isRunning.get() && (System.currentTimeMillis() - lastInputPollMs) < 15_000L
        }

        fun pushControllerAction(action: String, detail: String) {
            synchronized(inputLock) {
                inputQueue.add(ControllerInputEvent(nextInputSeq++, action, detail))
                if (inputQueue.size > 64) {
                    inputQueue.removeAt(0)
                }
                inputLock.notifyAll()
            }
        }

        private val DECKS_URI: Uri = Uri.parse("content://com.ichi2.anki.flashcards/decks")
        private val SCHEDULE_URI: Uri = Uri.parse("content://com.ichi2.anki.flashcards/schedule")
        private val SOUND_REGEX = Regex("""\[sound:([^\]]+)]""", RegexOption.IGNORE_CASE)
        private val ITALIC_REGEX = Regex("""<(i|em)\b|font-style\s*:\s*italic""", RegexOption.IGNORE_CASE)

        private val MIME_TYPES = mapOf(
            ".mp3" to "audio/mpeg",
            ".ogg" to "audio/ogg",
            ".oga" to "audio/ogg",
            ".wav" to "audio/wav",
            ".m4a" to "audio/mp4",
            ".aac" to "audio/aac",
            ".opus" to "audio/opus",
            ".webm" to "audio/webm",
            ".flac" to "audio/flac",
            ".png" to "image/png",
            ".jpg" to "image/jpeg",
            ".jpeg" to "image/jpeg",
            ".gif" to "image/gif",
            ".webp" to "image/webp",
            ".svg" to "image/svg+xml",
            ".bmp" to "image/bmp"
        )
        private val IMG_REGEX = Regex(
            """<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))""",
            RegexOption.IGNORE_CASE
        )
        private val ANSWER_HR_REGEX = Regex(
            "<hr[^>]*id\\s*=\\s*[\"']?answer[\"']?[^>]*>",
            RegexOption.IGNORE_CASE
        )
        private val IO_CLOZE_REGEX = Regex(
            """\{\{c(\d+)::image-occlusion:(rect|ellipse|poly):([^}]+)\}\}""",
            RegexOption.IGNORE_CASE
        )
    }

    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val pool: ExecutorService = Executors.newFixedThreadPool(12)
    private var mediaPlayer: MediaPlayer? = null
    private val mediaLock = Any()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForegroundCompat()
        if (isRunning.compareAndSet(false, true)) {
            startHttpServer()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning.set(false)
        synchronized(inputLock) {
            inputLock.notifyAll()
        }
        stopNativeMedia()
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        acceptThread?.interrupt()
        pool.shutdownNow()
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Even G2 Anki Bridge",
                NotificationManager.IMPORTANCE_LOW
            )
            channel.description = "Pont HTTP local AnkiDroid sur 127.0.0.1:$PORT"
            val manager = getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }
    }

    private fun startForegroundCompat() {
        val openIntent = Intent(this, MainActivity::class.java)
        val pending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            android.app.Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            android.app.Notification.Builder(this)
        }

        val notif = builder
            .setContentTitle("Even G2 Anki Bridge actif")
            .setContentText("Pont AnkiDroid prêt sur 127.0.0.1:$PORT")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(pending)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun startHttpServer() {
        acceptThread = Thread {
            try {
                val socket = ServerSocket(PORT, 50, InetAddress.getByName("127.0.0.1"))
                serverSocket = socket
                while (isRunning.get() && !socket.isClosed) {
                    val client = socket.accept()
                    pool.execute {
                        try {
                            handleClient(client)
                        } catch (_: IOException) {
                            // The client can disconnect while a request or response is in flight.
                        }
                    }
                }
            } catch (_: Exception) {
                isRunning.set(false)
            }
        }.apply {
            name = "AnkiBridgeHttpAccept"
            start()
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            s.soTimeout = 20_000
            val input = BufferedInputStream(s.getInputStream())
            val output = s.getOutputStream()

            val requestLine = readAsciiLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase(Locale.US)
            val rawTarget = parts[1]

            val headers = mutableMapOf<String, String>()
            while (true) {
                val line = readAsciiLine(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    headers[line.substring(0, colon).trim().lowercase(Locale.US)] =
                        line.substring(colon + 1).trim()
                }
            }

            if (method == "OPTIONS") {
                sendTextResponse(output, 204, "No Content", "text/plain", "")
                return
            }

            val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
            val bodyBytes = if (contentLength > 0 && contentLength <= 1_048_576) {
                readExactBytes(input, contentLength)
            } else {
                ByteArray(0)
            }

            val qIdx = rawTarget.indexOf('?')
            val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
            val query = if (qIdx >= 0) rawTarget.substring(qIdx + 1) else ""

            try {
                when {
                    (method == "GET" || method == "HEAD") && path == "/api/local-anki/decks" -> {
                        val json = queryDecksJson()
                        sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", if (method == "HEAD") "" else json)
                    }

                    (method == "GET" || method == "HEAD") && path == "/api/local-anki/debug" -> {
                        val json = queryDebugJson()
                        sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", if (method == "HEAD") "" else json)
                    }

                    (method == "GET" || method == "HEAD") && path == "/api/local-anki/debug-card" -> {
                        val params = parseQueryParams(query)
                        val noteId = params["noteId"]?.toLongOrNull() ?: -1L
                        val ord = params["ord"]?.toIntOrNull() ?: 0
                        val out = JSONObject()
                        contentResolver.query(
                            Uri.parse("content://com.ichi2.anki.flashcards/notes/$noteId/cards/$ord"),
                            null, null, null, null
                        )?.use { c ->
                            if (c.moveToFirst()) {
                                for (i in 0 until c.columnCount) {
                                    out.put(c.getColumnName(i), try { c.getString(i) } catch (_: Exception) { null })
                                }
                            }
                        }
                        out.put("flds", queryNoteFields(noteId))
                        sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", out.toString())
                    }

                    (method == "GET" || method == "HEAD") && path == "/api/local-anki/cards" -> {
                        val params = parseQueryParams(query)
                        val deckId = params["deckId"] ?: ""
                        val limit = (params["limit"]?.toIntOrNull() ?: 40).coerceIn(1, 100)
                        if (deckId.isEmpty()) {
                            sendJsonError(output, 400, "Paramètre deckId manquant")
                        } else {
                            val json = queryCardsJson(deckId, limit)
                            sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", if (method == "HEAD") "" else json)
                        }
                    }

                    method == "POST" && path == "/api/local-anki/answer" -> {
                        val payload = JSONObject(String(bodyBytes, Charsets.UTF_8))
                        val noteId = payload.optLong("noteId", -1L)
                        val cardOrd = payload.optInt("cardOrd", -1)
                        val ease = payload.optInt("ease", 3).coerceIn(1, 4)
                        val timeTakenMs = payload.optLong("timeTakenMs", 5000L)
                        val deckId = payload.optString("deckId", "").ifBlank { null }
                        val ok = submitAnswer(noteId, cardOrd, ease, timeTakenMs)
                        val resp = JSONObject().put("ok", ok)
                        if (ok && deckId != null) {
                            queryDeckMeta(deckId)?.let { meta -> resp.put("counts", meta) }
                        }
                        sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", resp.toString())
                    }

                    method == "POST" && path == "/api/local-anki/suspend" -> {
                        val payload = JSONObject(String(bodyBytes, Charsets.UTF_8))
                        val noteId = payload.optLong("noteId", -1L)
                        val cardOrd = payload.optInt("cardOrd", -1)
                        val deckId = payload.optString("deckId", "").ifBlank { null }
                        val ok = submitSuspend(noteId, cardOrd)
                        val resp = JSONObject().put("ok", ok)
                        if (ok && deckId != null) {
                            queryDeckMeta(deckId)?.let { meta -> resp.put("counts", meta) }
                        }
                        sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", resp.toString())
                    }

                    method == "POST" && path == "/api/local-anki/play" -> {
                        val payload = JSONObject(String(bodyBytes, Charsets.UTF_8))
                        val filename = payload.optString("filename", "").let {
                            if (it.isBlank()) null else File(it).name
                        }
                        val url = payload.optString("url", "").ifBlank { null }
                        val ok = playNativeMedia(filename, url)
                        if (ok) {
                            sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", JSONObject().put("ok", true).toString())
                        } else {
                            sendJsonError(output, 404, "Audio introuvable")
                        }
                    }

                    method == "POST" && path == "/api/local-anki/stop" -> {
                        stopNativeMedia()
                        sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", JSONObject().put("ok", true).toString())
                    }

                    method == "POST" && path == "/api/local-anki/sync" -> {
                        val ok = triggerAnkiDroidSync()
                        if (ok) {
                            sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", JSONObject().put("ok", true).toString())
                        } else {
                            sendJsonError(output, 500, "Impossible de lancer la synchro AnkiDroid")
                        }
                    }

                    (method == "GET" || method == "HEAD") && path == "/api/local-anki/input" -> {
                        val params = parseQueryParams(query)
                        val since = params["since"]?.toLongOrNull() ?: -1L
                        val waitMs = (params["wait"]?.toLongOrNull() ?: 10_000L).coerceIn(0L, 15_000L)
                        val json = pollInputEventsJson(since, if (method == "HEAD") 0L else waitMs)
                        sendTextResponse(output, 200, "OK", "application/json; charset=utf-8", if (method == "HEAD") "" else json)
                    }

                    (method == "GET" || method == "HEAD") && path.startsWith("/api/local-anki/media/") -> {
                        val encodedName = path.removePrefix("/api/local-anki/media/")
                        val filename = File(URLDecoder.decode(encodedName, "UTF-8")).name
                        serveMedia(output, filename, method == "HEAD", headers["range"])
                    }

                    (method == "GET" || method == "HEAD") && !path.startsWith("/api/") -> {
                        serveWebAsset(output, path, method == "HEAD")
                    }

                    else -> {
                        sendJsonError(output, 404, "Route inconnue")
                    }
                }
            } catch (io: IOException) {
                throw io
            } catch (sec: SecurityException) {
                sendJsonError(output, 403, "Permission AnkiDroid manquante: ${sec.message}")
            } catch (e: Exception) {
                sendJsonError(output, 500, e.message ?: "Erreur interne")
            }
        }
    }

    private fun pollInputEventsJson(since: Long, waitMs: Long): String {
        lastInputPollMs = System.currentTimeMillis()
        synchronized(inputLock) {
            if (since < 0L) {
                return JSONObject()
                    .put("seq", nextInputSeq - 1L)
                    .put("accessibilityEnabled", AnkiControllerService.isConnected.get())
                    .put("events", JSONArray())
                    .toString()
            }

            if (waitMs > 0L && inputQueue.none { it.seq > since } && isRunning.get()) {
                val deadline = System.currentTimeMillis() + waitMs
                while (isRunning.get() && inputQueue.none { it.seq > since }) {
                    val remaining = deadline - System.currentTimeMillis()
                    if (remaining <= 0L) break
                    try {
                        inputLock.wait(remaining)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }

            lastInputPollMs = System.currentTimeMillis()
            val eventsArr = JSONArray()
            var latestSeq = since
            for (ev in inputQueue) {
                if (ev.seq > since) {
                    eventsArr.put(
                        JSONObject()
                            .put("seq", ev.seq)
                            .put("action", ev.action)
                            .put("detail", ev.detail)
                    )
                    if (ev.seq > latestSeq) {
                        latestSeq = ev.seq
                    }
                }
            }
            if (latestSeq < nextInputSeq - 1L && eventsArr.length() == 0) {
                latestSeq = maxOf(since, nextInputSeq - 1L)
            }

            return JSONObject()
                .put("seq", latestSeq)
                .put("accessibilityEnabled", AnkiControllerService.isConnected.get())
                .put("lastUnmappedKey", AnkiControllerService.lastUnmappedKey)
                .put("events", eventsArr)
                .toString()
        }
    }

    private fun queryDebugJson(): String {
        val out = JSONObject()
        val decksSample = JSONArray()
        contentResolver.query(DECKS_URI, null, null, null, null)?.use { c ->
            out.put("deckColumns", JSONArray(c.columnNames.toList()))
            var n = 0
            while (c.moveToNext() && n < 10) {
                val row = JSONObject()
                for (i in 0 until c.columnCount) {
                    row.put(c.getColumnName(i), c.getString(i))
                }
                decksSample.put(row)
                n++
            }
        }
        out.put("decksSample", decksSample)

        val schedSample = JSONArray()
        contentResolver.query(SCHEDULE_URI, null, null, null, null)?.use { c ->
            out.put("scheduleColumns", JSONArray(c.columnNames.toList()))
            var n = 0
            while (c.moveToNext() && n < 5) {
                val row = JSONObject()
                for (i in 0 until c.columnCount) {
                    row.put(c.getColumnName(i), c.getString(i))
                }
                schedSample.put(row)
                n++
            }
        }
        out.put("scheduleDefaultSample", schedSample)
        return out.toString()
    }

    private fun parseDeckCounts(rawCounts: String?): Triple<Int, Int, Int> {
        if (rawCounts.isNullOrEmpty()) return Triple(0, 0, 0)
        return try {
            val arr = JSONArray(rawCounts)
            // FlashCardsContract.Deck.DECK_COUNTS order: [learn, review, new]
            val learnCards = arr.optInt(0, 0).coerceAtLeast(0)
            val reviewCards = arr.optInt(1, 0).coerceAtLeast(0)
            val newCards = arr.optInt(2, 0).coerceAtLeast(0)
            Triple(newCards, learnCards, reviewCards)
        } catch (_: Exception) {
            Triple(0, 0, 0)
        }
    }

    private fun queryDecksJson(): String {
        val decksArray = JSONArray()
        contentResolver.query(DECKS_URI, null, null, null, null)?.use { cursor ->
            val idxId = cursor.getColumnIndex("deck_id")
            val idxName = cursor.getColumnIndex("deck_name")
            val idxCounts = cursor.getColumnIndex("deck_count").let {
                if (it >= 0) it else cursor.getColumnIndex("deck_counts")
            }

            while (cursor.moveToNext()) {
                val id = if (idxId >= 0) cursor.getLong(idxId).toString() else continue
                val name = if (idxName >= 0) cursor.getString(idxName) ?: "Anki" else "Anki"
                val rawCounts = if (idxCounts >= 0) cursor.getString(idxCounts) else null
                val (newCards, learnCards, reviewCards) = parseDeckCounts(rawCounts)
                val due = newCards + learnCards + reviewCards
                decksArray.put(
                    JSONObject()
                        .put("id", id)
                        .put("name", name)
                        .put("newCards", newCards)
                        .put("learnCards", learnCards)
                        .put("reviewCards", reviewCards)
                        .put("totalCards", maxOf(due, 1))
                        .put("dueCards", due)
                )
            }
        }

        // Sort decks by dueCards descending
        val list = mutableListOf<JSONObject>()
        for (i in 0 until decksArray.length()) {
            list.add(decksArray.getJSONObject(i))
        }
        list.sortByDescending { it.optInt("dueCards", 0) }

        val sorted = JSONArray()
        for (item in list) sorted.put(item)

        return JSONObject()
            .put("profile", "AnkiDroid")
            .put("decks", sorted)
            .toString()
    }

    private fun queryDeckMeta(deckId: String): JSONObject? {
        contentResolver.query(DECKS_URI, null, null, null, null)?.use { cursor ->
            val idxId = cursor.getColumnIndex("deck_id")
            val idxName = cursor.getColumnIndex("deck_name")
            val idxCounts = cursor.getColumnIndex("deck_count").let {
                if (it >= 0) it else cursor.getColumnIndex("deck_counts")
            }
            while (cursor.moveToNext()) {
                if (idxId >= 0 && cursor.getLong(idxId).toString() == deckId) {
                    val name = if (idxName >= 0) cursor.getString(idxName) ?: "AnkiDroid" else "AnkiDroid"
                    val rawCounts = if (idxCounts >= 0) cursor.getString(idxCounts) else null
                    val (newCards, learnCards, reviewCards) = parseDeckCounts(rawCounts)
                    val due = newCards + learnCards + reviewCards
                    return JSONObject()
                        .put("name", name)
                        .put("newCards", newCards)
                        .put("learnCards", learnCards)
                        .put("reviewCards", reviewCards)
                        .put("dueCards", due)
                }
            }
        }
        return null
    }

    private fun queryCardsJson(deckId: String, limit: Int): String {
        val deckMeta = queryDeckMeta(deckId)
        val deckName = deckMeta?.optString("name", "AnkiDroid") ?: "AnkiDroid"
        val localDeckId = "local-$deckId"
        val cardsArray = JSONArray()

        val selectionsToTry = listOf("limit=?, deckID=?", "limit=?,deckID=?")
        var cursor = null as android.database.Cursor?
        for (sel in selectionsToTry) {
            val c = contentResolver.query(
                SCHEDULE_URI,
                null,
                sel,
                arrayOf(limit.toString(), deckId),
                null
            )
            if (c != null && c.count > 0) {
                cursor = c
                break
            }
            c?.close()
        }

        cursor?.use { c ->
            val idxNoteId = c.getColumnIndex("note_id")
            val idxCardOrd = c.getColumnIndex("ord").let {
                if (it >= 0) it else c.getColumnIndex("card_ord")
            }
            val idxNextReviewTimes = c.getColumnIndex("next_review_times").let {
                if (it >= 0) it else c.getColumnIndex("next_review_texts")
            }

            while (c.moveToNext()) {
                if (idxNoteId < 0 || idxCardOrd < 0) continue
                val noteId = c.getLong(idxNoteId)
                val cardOrd = c.getInt(idxCardOrd)
                val nextReviewTimesJson = if (idxNextReviewTimes >= 0) {
                    parseNextReviewTimes(c.getString(idxNextReviewTimes))
                } else null

                val flds = queryNoteFields(noteId)
                val fields = flds?.split("\u001f") ?: emptyList()

                val ioOcclusion = parseImageOcclusion(fields, cardOrd)
                var frontRaw = ""
                var backRaw = ""
                var usedRendered = false
                var extraRaw = ""

                if (ioOcclusion != null) {
                    frontRaw = fields.getOrNull(2).orEmpty()
                    backRaw = fields.getOrNull(3).orEmpty()
                } else if (fields.isNotEmpty()) {
                    val isReversed = cardOrd == 1 && fields.size >= 2
                    frontRaw = if (isReversed) fields[1] else fields[0]
                    backRaw = if (isReversed) {
                        fields[0]
                    } else {
                        fields.getOrNull(1)?.takeIf { it.isNotBlank() }
                            ?: fields.drop(1).filter { it.isNotBlank() }.joinToString("\n")
                    }
                    extraRaw = fields.drop(2).joinToString("\n")
                } else {
                    val simple = querySimpleCard(noteId, cardOrd)
                    frontRaw = simple.first
                    backRaw = simple.second
                }

                val renderedSides = if (ioOcclusion != null) null else queryRenderedCardSides(noteId, cardOrd)
                // Multi-field / multi-template notes (Ultimate Geography, Départements, US States…):
                // the raw fields[0]/fields[1] mapping is wrong, use AnkiDroid's rendered card instead.
                if (renderedSides != null && (fields.size > 2 || cardOrd > 1 || fields.isEmpty())) {
                    val rFront = renderedSides.first
                    val rBack = renderedSides.second
                    if (cleanAnkiHtml(rFront).isNotBlank() || extractImages(rFront).isNotEmpty()) {
                        frontRaw = rFront
                        backRaw = rBack
                        usedRendered = true
                    }
                }
                val frontImages = if (ioOcclusion != null) {
                    extractImages(fields.getOrNull(1).orEmpty()).distinct()
                } else {
                    (renderedSides?.first?.let { extractImages(it) } ?: emptyList())
                        .ifEmpty { extractImages(frontRaw) }.distinct()
                }
                val backImages = if (ioOcclusion != null) {
                    emptyList()
                } else {
                    (renderedSides?.second?.let { extractImages(it) } ?: emptyList())
                        .ifEmpty { extractImages(backRaw) }.distinct()
                        .filter { it !in frontImages }
                }
                val renderedFrontAudio = renderedSides?.first?.let { extractSounds(it) } ?: emptyList()
                val renderedBackAudio = renderedSides?.second?.let { extractSounds(it) } ?: emptyList()

                val frontAudio: List<String>
                val backAudio: List<String>
                if (renderedFrontAudio.isNotEmpty() || renderedBackAudio.isNotEmpty()) {
                    frontAudio = renderedFrontAudio.distinct()
                    backAudio = renderedBackAudio.distinct()
                } else {
                    val rawFrontAudio = extractSounds(frontRaw).distinct()
                    val rawBackAudio = extractSounds(backRaw).toMutableList()
                    val extraAudio = extractSounds(extraRaw)
                    if (extraAudio.isNotEmpty() && rawFrontAudio.isEmpty() && rawBackAudio.isEmpty()) {
                        rawBackAudio.addAll(extraAudio)
                    }
                    frontAudio = rawFrontAudio
                    backAudio = rawBackAudio.distinct()
                }

                val cleanSide: (String) -> String = { raw ->
                    if (usedRendered) normalizeRenderedText(cleanAnkiHtml(raw)) else cleanAnkiHtml(raw)
                }
                val front = cleanSide(frontRaw).ifBlank {
                    if (frontImages.isNotEmpty()) "?" else "(Recto vide)"
                }
                val back = cleanSide(backRaw).ifBlank {
                    when {
                        ioOcclusion != null -> "Zone révélée (zoom)"
                        backImages.isNotEmpty() -> ""
                        else -> "(Verso vide)"
                    }
                }
                val frontItalic = ITALIC_REGEX.containsMatchIn(frontRaw)
                val backItalic = ITALIC_REGEX.containsMatchIn(backRaw)

                val cardJson = JSONObject()
                    .put("id", "ankidroid-$noteId-$cardOrd")
                    .put("deckId", localDeckId)
                    .put("front", front)
                    .put("back", back)
                    .put("noteId", noteId)
                    .put("cardOrd", cardOrd)
                    .put("reps", 1)
                    .put("intervalDays", 1)
                    .put("ease", 2.5)
                    .put("lapses", 0)
                    .put("dueAt", 0)

                if (nextReviewTimesJson != null) {
                    cardJson.put("nextReviewTimes", nextReviewTimesJson)
                }
                if (ioOcclusion != null) {
                    cardJson.put("imageOcclusion", ioOcclusion)
                }

                if (frontAudio.isNotEmpty()) {
                    cardJson.put("frontAudio", JSONArray(frontAudio))
                }
                if (backAudio.isNotEmpty()) {
                    cardJson.put("backAudio", JSONArray(backAudio))
                }
                if (frontItalic) {
                    cardJson.put("frontItalic", true)
                }
                if (backItalic) {
                    cardJson.put("backItalic", true)
                }
                if (frontImages.isNotEmpty()) {
                    cardJson.put("frontImages", JSONArray(frontImages))
                }
                if (backImages.isNotEmpty()) {
                    cardJson.put("backImages", JSONArray(backImages))
                }

                cardsArray.put(cardJson)
            }
        }

        val deckJson = JSONObject()
            .put("id", localDeckId)
            .put("name", deckName)
            .put("source", "local-anki")
            .put("remoteDeckId", deckId)
        if (deckMeta != null) {
            val due = deckMeta.optInt("dueCards", 0)
            deckJson
                .put("remoteNewCount", deckMeta.optInt("newCards", 0))
                .put("remoteLearnCount", deckMeta.optInt("learnCards", 0))
                .put("remoteReviewCount", deckMeta.optInt("reviewCards", 0))
                .put("remoteDueCount", due)
                .put("remoteTotalCount", maxOf(due, 1))
        }

        return JSONObject()
            .put("deck", deckJson)
            .put("cards", cardsArray)
            .toString()
    }

    private fun parseNextReviewTimes(raw: String?): JSONObject? {
        if (raw.isNullOrBlank()) return null
        return try {
            val arr = JSONArray(raw)
            if (arr.length() < 2) return null
            val out = JSONObject()
            when (arr.length()) {
                2 -> {
                    out.put("again", arr.optString(0, ""))
                    out.put("good", arr.optString(1, ""))
                }
                3 -> {
                    out.put("again", arr.optString(0, ""))
                    out.put("good", arr.optString(1, ""))
                    out.put("easy", arr.optString(2, ""))
                }
                else -> {
                    out.put("again", arr.optString(0, ""))
                    out.put("hard", arr.optString(1, ""))
                    out.put("good", arr.optString(2, ""))
                    out.put("easy", arr.optString(3, ""))
                }
            }
            out
        } catch (_: Exception) {
            null
        }
    }

    private fun parseImageOcclusion(fields: List<String>, cardOrd: Int): JSONObject? {
        val occlusionField = fields.getOrNull(0) ?: return null
        if (!occlusionField.contains("image-occlusion:", ignoreCase = true)) return null
        val imageField = fields.getOrNull(1) ?: return null
        if (extractImages(imageField).isEmpty()) return null

        val shapes = JSONArray()
        for (match in IO_CLOZE_REGEX.findAll(occlusionField)) {
            val ord = match.groupValues[1].toIntOrNull() ?: continue
            val shapeType = match.groupValues[2].lowercase(Locale.US)
            val params = match.groupValues[3]
            val kv = mutableMapOf<String, String>()
            for (token in params.split(":")) {
                val eq = token.indexOf('=')
                if (eq > 0) {
                    kv[token.substring(0, eq).trim().lowercase(Locale.US)] = token.substring(eq + 1).trim()
                }
            }
            val left = kv["left"]?.toDoubleOrNull() ?: continue
            val top = kv["top"]?.toDoubleOrNull() ?: continue
            val width = kv["width"]?.toDoubleOrNull() ?: continue
            val height = kv["height"]?.toDoubleOrNull() ?: continue
            val hideAll = (kv["oi"]?.toIntOrNull() ?: 1) != 0
            shapes.put(
                JSONObject()
                    .put("ord", ord)
                    .put("shape", shapeType)
                    .put("left", left)
                    .put("top", top)
                    .put("width", width)
                    .put("height", height)
                    .put("hideAll", hideAll)
            )
        }
        if (shapes.length() == 0) return null
        return JSONObject()
            .put("activeOrd", cardOrd + 1)
            .put("shapes", shapes)
    }

    private fun queryNoteFields(noteId: Long): String? {
        val noteUri = Uri.parse("content://com.ichi2.anki.flashcards/notes/$noteId")
        contentResolver.query(noteUri, arrayOf("flds"), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val idx = c.getColumnIndex("flds")
                if (idx >= 0) return c.getString(idx)
            }
        }
        return null
    }

    private fun queryRenderedCardSides(noteId: Long, cardOrd: Int): Pair<String, String>? {
        val cardUri = Uri.parse("content://com.ichi2.anki.flashcards/notes/$noteId/cards/$cardOrd")
        contentResolver.query(cardUri, null, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val qSimpleIdx = c.getColumnIndex("question_simple")
                val qFullIdx = c.getColumnIndex("question")
                var q = if (qSimpleIdx >= 0) c.getString(qSimpleIdx) ?: "" else ""
                if (q.isBlank() && qFullIdx >= 0) q = c.getString(qFullIdx) ?: ""

                val pureIdx = c.getColumnIndex("answer_pure")
                var a = if (pureIdx >= 0) c.getString(pureIdx) ?: "" else ""
                if (a.isBlank()) {
                    val aSimpleIdx = c.getColumnIndex("answer_simple")
                    val aFullIdx = c.getColumnIndex("answer")
                    var fullAnswer = if (aSimpleIdx >= 0) c.getString(aSimpleIdx) ?: "" else ""
                    if (fullAnswer.isBlank() && aFullIdx >= 0) fullAnswer = c.getString(aFullIdx) ?: ""
                    a = extractRenderedAnswer(q, fullAnswer)
                }

                if (q.isNotBlank() || a.isNotBlank()) {
                    return q to a
                }
            }
        }
        return null
    }

    private fun extractRenderedAnswer(question: String, answer: String): String {
        val front = question.trim()
        val back = answer.trim()
        val backParts = ANSWER_HR_REGEX.split(back, limit = 2)
        if (backParts.size == 1) return back.removePrefix(front).trim()

        val frontParts = ANSWER_HR_REGEX.split(front, limit = 2)
        if (frontParts.size == 1 || frontParts[0].trim() == backParts[0].trim()) {
            return backParts[1].trim()
        }

        // Some map templates replace the prompt above the separator and repeat the map below it.
        return if (frontParts[1].trim() == backParts[1].trim()) backParts[0].trim() else back
    }

    private fun querySimpleCard(noteId: Long, cardOrd: Int): Pair<String, String> {
        val cardUri = Uri.parse("content://com.ichi2.anki.flashcards/notes/$noteId/cards/$cardOrd")
        contentResolver.query(cardUri, null, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val qIdx = c.getColumnIndex("question_simple")
                val aIdx = c.getColumnIndex("answer_simple")
                val q = if (qIdx >= 0) c.getString(qIdx) ?: "" else ""
                val a = if (aIdx >= 0) c.getString(aIdx) ?: "" else ""
                return q to a
            }
        }
        return "" to ""
    }

    private fun triggerAnkiDroidSync(): Boolean {
        return try {
            val intent = Intent("com.ichi2.anki.DO_SYNC")
                .setPackage("com.ichi2.anki")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val launchCtx: Context = AnkiControllerService.activeInstance ?: this
            launchCtx.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun submitAnswer(noteId: Long, cardOrd: Int, ease: Int, timeTakenMs: Long): Boolean {
        if (noteId < 0 || cardOrd < 0) return false
        val values = ContentValues().apply {
            put("note_id", noteId)
            put("ord", cardOrd)
            put("answer_ease", ease)
            put("time_taken", timeTakenMs)
        }
        return contentResolver.update(SCHEDULE_URI, values, null, null) > 0
    }

    private fun submitSuspend(noteId: Long, cardOrd: Int): Boolean {
        if (noteId < 0 || cardOrd < 0) return false
        val values = ContentValues().apply {
            put("note_id", noteId)
            put("ord", cardOrd)
            put("suspended", 1)
        }
        return contentResolver.update(SCHEDULE_URI, values, null, null) > 0
    }

    private fun extractSounds(raw: String): List<String> {
        if (raw.isEmpty()) return emptyList()
        return SOUND_REGEX.findAll(raw).mapNotNull { match ->
            val name = match.groupValues.getOrNull(1)?.trim().orEmpty()
            if (name.isEmpty()) null
            else "http://127.0.0.1:$PORT/api/local-anki/media/${URLEncoder.encode(name, "UTF-8").replace("+", "%20")}"
        }.toList()
    }

    /** Tidy text from rendered multi-field templates: drop separators, merge lone "?" lines. */
    private fun normalizeRenderedText(text: String): String {
        val lines = text.lines().map { it.trim() }.filter { it.isNotEmpty() && it != "---" }.toMutableList()
        if (lines.size > 1) {
            val merged = mutableListOf<String>()
            var pendingQuestion = false
            for (line in lines) {
                if (line == "?") {
                    if (merged.isNotEmpty()) merged[merged.size - 1] = merged.last() + " ?" else pendingQuestion = true
                } else {
                    merged.add(line)
                }
            }
            if (pendingQuestion && merged.isNotEmpty()) merged[merged.size - 1] = merged.last() + " ?"
            return merged.joinToString("\n")
        }
        return lines.joinToString("\n")
    }

    private fun extractImages(raw: String): List<String> {
        if (raw.isEmpty()) return emptyList()
        return IMG_REGEX.findAll(raw).mapNotNull { m ->
            val src = (m.groupValues.getOrNull(1)?.takeIf { it.isNotEmpty() }
                ?: m.groupValues.getOrNull(2)?.takeIf { it.isNotEmpty() }
                ?: m.groupValues.getOrNull(3).orEmpty()).trim()
            when {
                src.isEmpty() -> null
                src.startsWith("data:", ignoreCase = true) -> null
                src.startsWith("http://", ignoreCase = true) || src.startsWith("https://", ignoreCase = true) -> src
                else -> {
                    val decoded = try { URLDecoder.decode(src.replace("+", "%2B"), "UTF-8") } catch (_: Exception) { src }
                    val name = File(decoded.replace("&amp;", "&")).name
                    if (name.isBlank()) null
                    else "http://127.0.0.1:$PORT/api/local-anki/media/${URLEncoder.encode(name, "UTF-8").replace("+", "%20")}"
                }
            }
        }.toList()
    }

    private fun cleanAnkiHtml(raw: String): String {
        if (raw.isEmpty()) return ""
        val cleaned = raw
            .replace(Regex("<style[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), "")
            .replace(Regex("<script[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), "")
            .replace(SOUND_REGEX, "")
            .replace(Regex("<br\\s*/?>", RegexOption.IGNORE_CASE), "\n")
            .replace(Regex("</(p|div|li|tr|h[1-6])>", RegexOption.IGNORE_CASE), "\n")
            .replace(Regex("<hr\\s*/?>", RegexOption.IGNORE_CASE), "\n---\n")
            .replace(Regex("<[^>]+>"), "")
            .replace("&nbsp;", " ")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")

        return cleaned.lines()
            .map { it.trim() }
            .filterIndexed { idx, line -> line.isNotEmpty() || idx > 0 }
            .joinToString("\n")
            .trim()
    }

    private fun resolveAppMediaFile(filename: String): File? {
        val dir = getExternalFilesDir("media") ?: return null
        val file = File(dir, filename)
        return if (file.exists() && file.canRead()) file else null
    }

    private fun findSafMediaDocument(filename: String): DocumentFile? {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val treeUriStr = prefs.getString(PREF_MEDIA_TREE_URI, null) ?: return null
        val treeDoc = DocumentFile.fromTreeUri(this, Uri.parse(treeUriStr)) ?: return null
        val direct = treeDoc.findFile(filename)
        if (direct != null && direct.exists()) return direct
        val subMedia = treeDoc.findFile("collection.media")?.findFile(filename)
        if (subMedia != null && subMedia.exists()) return subMedia
        return null
    }

    private fun findDirectExternalMediaFile(filename: String): File? {
        val extRoot = Environment.getExternalStorageDirectory()
        val candidates = listOf(
            File(extRoot, "AnkiDroid/collection.media/$filename"),
            File(extRoot, "Android/data/com.ichi2.anki/files/AnkiDroid/collection.media/$filename")
        )
        return candidates.firstOrNull { it.exists() && it.canRead() }
    }

    private fun stopNativeMedia() {
        synchronized(mediaLock) {
            val mp = mediaPlayer ?: return
            mediaPlayer = null
            try {
                if (mp.isPlaying) mp.stop()
            } catch (_: Exception) {
            }
            try {
                mp.release()
            } catch (_: Exception) {
            }
        }
    }

    private fun playNativeMedia(filename: String?, url: String?): Boolean {
        stopNativeMedia()

        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()

        if (!filename.isNullOrBlank() && !filename.contains("..")) {
            // 1. Live SAF folder (/AnkiDroid or /AnkiDroid/collection.media)
            val safDoc = findSafMediaDocument(filename)
            if (safDoc != null) {
                return startMediaPlayer { mp ->
                    mp.setAudioAttributes(attrs)
                    mp.setDataSource(this, safDoc.uri)
                    mp.prepare()
                    mp.start()
                }
            }

            // 2. Direct /sdcard/AnkiDroid/collection.media fallback
            val directFile = findDirectExternalMediaFile(filename)
            if (directFile != null) {
                return startMediaPlayer { mp ->
                    mp.setAudioAttributes(attrs)
                    mp.setDataSource(directFile.absolutePath)
                    mp.prepare()
                    mp.start()
                }
            }

            // 3. App-local mirrored media fallback
            val localFile = resolveAppMediaFile(filename)
            if (localFile != null) {
                return startMediaPlayer { mp ->
                    mp.setAudioAttributes(attrs)
                    mp.setDataSource(localFile.absolutePath)
                    mp.prepare()
                    mp.start()
                }
            }
        }

        if (!url.isNullOrBlank() &&
            (url.startsWith("http://") || url.startsWith("https://")) &&
            !url.startsWith("http://127.0.0.1:$PORT/")
        ) {
            return startMediaPlayer { mp ->
                mp.setAudioAttributes(attrs)
                mp.setDataSource(url)
                mp.setOnPreparedListener { player ->
                    try {
                        player.start()
                    } catch (_: Exception) {
                    }
                }
                mp.prepareAsync()
            }
        }

        return false
    }

    private inline fun startMediaPlayer(configure: (MediaPlayer) -> Unit): Boolean {
        synchronized(mediaLock) {
            val mp = MediaPlayer()
            return try {
                mp.setOnCompletionListener { player ->
                    synchronized(mediaLock) {
                        if (mediaPlayer === player) {
                            mediaPlayer = null
                        }
                    }
                    try {
                        player.release()
                    } catch (_: Exception) {
                    }
                }
                mp.setOnErrorListener { player, _, _ ->
                    synchronized(mediaLock) {
                        if (mediaPlayer === player) {
                            mediaPlayer = null
                        }
                    }
                    try {
                        player.release()
                    } catch (_: Exception) {
                    }
                    true
                }
                mediaPlayer = mp
                configure(mp)
                true
            } catch (_: Exception) {
                mediaPlayer = null
                try {
                    mp.release()
                } catch (_: Exception) {
                }
                false
            }
        }
    }

    private fun serveMedia(output: OutputStream, filename: String, isHead: Boolean, rangeHeader: String?) {
        if (filename.isBlank() || filename.contains("..")) {
            sendTextResponse(output, 400, "Bad Request", "text/plain", "Invalid filename")
            return
        }

        val dotIdx = filename.lastIndexOf('.')
        val ext = if (dotIdx >= 0) filename.substring(dotIdx).lowercase(Locale.US) else ""
        val mime = MIME_TYPES[ext] ?: "application/octet-stream"

        // 1. Live SAF folder (/AnkiDroid or /AnkiDroid/collection.media)
        val safDoc = findSafMediaDocument(filename)
        if (safDoc != null) {
            val totalLen = safDoc.length()
            contentResolver.openInputStream(safDoc.uri)?.use { stream ->
                sendStreamResponse(output, stream, totalLen, mime, isHead, rangeHeader)
                return
            }
        }

        // 2. Direct /sdcard/AnkiDroid/collection.media fallback
        val directFile = findDirectExternalMediaFile(filename)
        if (directFile != null) {
            FileInputStream(directFile).use { stream ->
                sendStreamResponse(output, stream, directFile.length(), mime, isHead, rangeHeader)
                return
            }
        }

        // 3. App-local mirrored media directory fallback
        val appLocalFile = resolveAppMediaFile(filename)
        if (appLocalFile != null) {
            FileInputStream(appLocalFile).use { stream ->
                sendStreamResponse(output, stream, appLocalFile.length(), mime, isHead, rangeHeader)
                return
            }
        }

        sendTextResponse(output, 404, "Not Found", "text/plain", "Media not found")
    }

    private fun serveWebAsset(output: OutputStream, rawPath: String, isHead: Boolean) {
        val trimmed = rawPath.trimStart('/')
        var cleanPath = if (trimmed.isEmpty()) "index.html" else trimmed
        if (cleanPath.contains("..")) {
            sendJsonError(output, 403, "Chemin interdit")
            return
        }

        var assetStream: InputStream? = try {
            assets.open("web/$cleanPath")
        } catch (_: IOException) {
            null
        }

        if (assetStream == null && !cleanPath.contains('.')) {
            cleanPath = "index.html"
            assetStream = try {
                assets.open("web/$cleanPath")
            } catch (_: IOException) {
                null
            }
        }

        if (assetStream == null) {
            sendTextResponse(output, 404, "Not Found", "text/plain", "Not found")
            return
        }

        val bytes = assetStream.use { it.readBytes() }
        val lower = cleanPath.lowercase(Locale.US)
        val mime = when {
            lower.endsWith(".html") -> "text/html; charset=utf-8"
            lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript; charset=utf-8"
            lower.endsWith(".css") -> "text/css; charset=utf-8"
            lower.endsWith(".json") -> "application/json; charset=utf-8"
            lower.endsWith(".svg") -> "image/svg+xml"
            lower.endsWith(".png") -> "image/png"
            lower.endsWith(".ico") -> "image/x-icon"
            lower.endsWith(".woff2") -> "font/woff2"
            else -> "application/octet-stream"
        }
        val cacheControl = if (lower.endsWith(".html")) "no-cache" else "public, max-age=3600"

        val hdr = buildString {
            append("HTTP/1.1 200 OK\r\n")
            appendCorsHeaders()
            append("Content-Type: $mime\r\n")
            append("Cache-Control: $cacheControl\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(hdr.toByteArray(Charsets.US_ASCII))
        if (!isHead && bytes.isNotEmpty()) {
            output.write(bytes)
        }
        output.flush()
    }

    private fun sendStreamResponse(
        output: OutputStream,
        stream: InputStream,
        totalLen: Long,
        mime: String,
        isHead: Boolean,
        rangeHeader: String?
    ) {
        val bytes = stream.readBytes()
        val size = if (totalLen > 0) totalLen.toInt() else bytes.size

        if (!rangeHeader.isNullOrBlank()) {
            val match = Regex("^bytes=(\\d+)-(\\d*)$", RegexOption.IGNORE_CASE).find(rangeHeader.trim())
            if (match != null) {
                val start = match.groupValues[1].toIntOrNull() ?: 0
                val end = match.groupValues[2].toIntOrNull()?.coerceAtMost(size - 1) ?: (size - 1)
                if (start in 0..end && end < bytes.size) {
                    val len = end - start + 1
                    val hdr = buildString {
                        append("HTTP/1.1 206 Partial Content\r\n")
                        appendCorsHeaders()
                        append("Content-Type: $mime\r\n")
                        append("Accept-Ranges: bytes\r\n")
                        append("Content-Range: bytes $start-$end/$size\r\n")
                        append("Content-Length: $len\r\n")
                        append("Connection: close\r\n\r\n")
                    }
                    output.write(hdr.toByteArray(Charsets.US_ASCII))
                    if (!isHead) {
                        output.write(bytes, start, len)
                    }
                    output.flush()
                    return
                }
            }
        }

        val hdr = buildString {
            append("HTTP/1.1 200 OK\r\n")
            appendCorsHeaders()
            append("Content-Type: $mime\r\n")
            append("Accept-Ranges: bytes\r\n")
            append("Cache-Control: public, max-age=3600\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(hdr.toByteArray(Charsets.US_ASCII))
        if (!isHead) {
            output.write(bytes)
        }
        output.flush()
    }

    private fun sendJsonError(output: OutputStream, code: Int, message: String) {
        val body = JSONObject().put("error", message).toString()
        val reason = if (code == 400) "Bad Request" else if (code == 403) "Forbidden" else if (code == 404) "Not Found" else "Internal Server Error"
        sendTextResponse(output, code, reason, "application/json; charset=utf-8", body)
    }

    private fun sendTextResponse(
        output: OutputStream,
        code: Int,
        reason: String,
        contentType: String,
        body: String
    ) {
        val bodyBytes = body.toByteArray(Charsets.UTF_8)
        val hdr = buildString {
            append("HTTP/1.1 $code $reason\r\n")
            appendCorsHeaders()
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${bodyBytes.size}\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(hdr.toByteArray(Charsets.US_ASCII))
        if (bodyBytes.isNotEmpty()) {
            output.write(bodyBytes)
        }
        output.flush()
    }

    private fun StringBuilder.appendCorsHeaders() {
        append("Access-Control-Allow-Origin: *\r\n")
        append("Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS\r\n")
        append("Access-Control-Allow-Headers: Content-Type, Range\r\n")
    }

    private fun parseQueryParams(query: String): Map<String, String> {
        if (query.isEmpty()) return emptyMap()
        val map = mutableMapOf<String, String>()
        for (pair in query.split("&")) {
            val eq = pair.indexOf('=')
            if (eq > 0) {
                val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                map[k] = v
            }
        }
        return map
    }

    private fun readAsciiLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (buf.size() == 0) null else String(buf.toByteArray(), Charsets.US_ASCII)
            }
            if (b == '\n'.code) {
                val arr = buf.toByteArray()
                val len = if (arr.isNotEmpty() && arr[arr.size - 1] == '\r'.code.toByte()) arr.size - 1 else arr.size
                return String(arr, 0, len, Charsets.US_ASCII)
            }
            buf.write(b)
        }
    }

    private fun readExactBytes(input: InputStream, count: Int): ByteArray {
        val buf = ByteArray(count)
        var offset = 0
        while (offset < count) {
            val read = input.read(buf, offset, count - offset)
            if (read == -1) break
            offset += read
        }
        return if (offset == count) buf else buf.copyOf(offset)
    }
}
