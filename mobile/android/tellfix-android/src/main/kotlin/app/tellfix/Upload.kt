package app.tellfix

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Timer
import java.util.UUID
import kotlin.concurrent.schedule

sealed interface Delivery {
    data class Sent(val id: String) : Delivery
    data object Queued : Delivery
    data object Dropped : Delivery
}

internal const val PNG_LIMIT = 5 * 1024 * 1024
internal const val AUDIO_LIMIT = 10 * 1024 * 1024
internal const val WEEK = 7L * 86400000

internal fun Report.writeMultipart(out: OutputStream, key: String, id: String) {
    fun line(value: String) = out.write(("$value\r\n").toByteArray())
    fun part(name: String, bytes: ByteArray, file: String? = null, mime: String? = null) {
        line("--Tellfix-$id")
        line("Content-Disposition: form-data; name=\"$name\"" + (file?.let { "; filename=\"$it\"" } ?: ""))
        if (mime != null) line("Content-Type: $mime")
        line("")
        out.write(bytes)
        line("")
    }
    part("json", encode(key).toByteArray())
    screenshot?.let { part("screenshot", it, "screenshot.png", "image/png") }
    audio?.let { part("audio", it, "note.m4a", "audio/mp4") }
    events?.let { part("events", it, "events.json", "application/json") }
    crash?.let { part("crash", it, "crash.json", "application/json") }
    video?.let { part("video", it, "recording.mp4", "video/mp4") }
    line("--Tellfix-$id--")
}

/** The server refused this report for good. */
internal class Rejected(message: String) : Exception(message)

/** The server answered, but could not take the report now. */
internal class Busy(val status: Int) : IOException("HTTP $status")

/** [limit] ends a stalled upload, which the read timeout does not cover. */
internal fun send(endpoint: String, file: File, limit: Long = 300000): String {
    // A malformed URI throws IllegalArgumentException, which the outbox does not catch.
    @Suppress("DEPRECATION")
    val connection = URL(endpoint).openConnection() as HttpURLConnection
    val id = file.nameWithoutExtension
    val deadline = Timer(true)
    deadline.schedule(limit) { connection.disconnect() }
    try {
        with(connection) {
            instanceFollowRedirects = false
            connectTimeout = 15000
            readTimeout = 30000
            requestMethod = "POST"
            doOutput = true
            setFixedLengthStreamingMode(file.length())
            setRequestProperty("Content-Type", "multipart/form-data; boundary=Tellfix-$id")
            setRequestProperty("Idempotency-Key", id)
            outputStream.use { out -> file.inputStream().use { it.copyTo(out) } }
            val status = responseCode
            if (status >= 500 || status < 0 || status == 408 || status == 429) throw Busy(status)
            val success = status == 200 || status == 201
            // HTTP bodies can arrive in several reads. A broken error body
            // must never change a permanent refusal into a retry.
            val json = runCatching {
                (if (success) inputStream else errorStream)?.bufferedReader()?.use { reader ->
                    val buffer = CharArray(8192)
                    var count = 0
                    while (count < buffer.size) {
                        val read = reader.read(buffer, count, buffer.size - count)
                        if (read < 0) break
                        count += read
                    }
                    JSONObject(String(buffer, 0, count))
                }
            }.getOrNull()
            if (success) return json?.optString("id")?.takeIf { it.isNotBlank() }
                ?: throw IOException("Missing report ID")
            throw Rejected(json?.optString("error")?.takeIf { it.isNotBlank() }
                ?: "Could not send feedback (HTTP $status).")
        }
    } finally {
        deadline.cancel()
        connection.disconnect()
    }
}

// Call from an IO worker. Rename before sending so process death after a
// successful POST still leaves the exact filtered request with its original key.
internal class Outbox(
    private val directory: File,
    private val key: String,
    private val endpoint: String,
    private val scope: CoroutineScope,
    private val transport: (String, File) -> String = { url, file -> send(url, file) },
) {
    private val destination = UUID.nameUUIDFromBytes("$key\u0000$endpoint".toByteArray()).toString()
    private var timer: Job? = null
    private var backoff = 10000L
    private var retrying = false

    // Names on the wire now, so a retry does not send a new report twice.
    private val sending = mutableSetOf<String>()

    /** Saves and sends at once, without waiting for older reports. */
    fun submit(report: Report): Delivery {
        val folder = File(directory, destination)
        folder.mkdirs()
        val id = UUID.randomUUID().toString()
        val temp = File(folder, "$id.tmp")
        val request = File(folder, "$id.upload")
        synchronized(this) { sending.add(request.name) }
        try {
            try {
                temp.outputStream().buffered().use { report.writeMultipart(it, key, id) }
                if (!temp.renameTo(request)) throw IOException("Could not save feedback.")
            } finally {
                temp.delete()
            }
            return try {
                Delivery.Sent(deliver(request))
            } catch (_: IOException) {
                schedule()
                Delivery.Queued
            }
        } finally {
            synchronized(this) { sending.remove(request.name) }
        }
    }

    private fun deliver(file: File): String {
        val result = try {
            transport(endpoint, file)
        } catch (e: Rejected) {
            file.delete()
            throw e
        }
        file.delete()
        return result
    }

    @Synchronized
    private fun schedule() {
        if (timer != null) return
        val wait = backoff
        backoff = (wait * 2).coerceAtMost(3600000L)
        timer = scope.launch {
            delay(wait)
            retry()
        }
    }

    fun retry(now: Long = System.currentTimeMillis()) {
        synchronized(this) {
            timer?.cancel()
            timer = null
            if (retrying) return schedule()
            retrying = true
        }
        val done = try {
            drain(now)
        } finally {
            synchronized(this) { retrying = false }
        }
        if (done) synchronized(this) { backoff = 10000L } else schedule()
    }

    /** False when a report is still waiting. */
    private fun drain(now: Long): Boolean {
        var done = true
        for (folder in directory.listFiles().orEmpty()) {
            for (file in folder.listFiles().orEmpty()) {
                if (now - file.lastModified() >= WEEK) {
                    file.delete()
                } else if (folder.name == destination && file.extension == "upload") {
                    if (synchronized(this) { file.name in sending }) continue
                    // Sent and removed since the folder was listed.
                    if (!file.exists()) continue
                    try {
                        deliver(file)
                    } catch (_: Rejected) {
                        // Permanent client error. Continue draining later reports.
                    } catch (e: Busy) {
                        // One report can fail on the server alone. A rate limit applies to all.
                        done = false
                        if (e.status == 429) return false
                    } catch (_: IOException) {
                        return false
                    }
                }
            }
        }
        return done
    }
}
