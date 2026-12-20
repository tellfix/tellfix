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
import java.util.UUID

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
    line("--Tellfix-$id--")
}

internal class Rejected(message: String) : Exception(message)

internal fun send(endpoint: String, file: File): String {
    val connection = URL(endpoint).openConnection() as HttpURLConnection
    val id = file.nameWithoutExtension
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
            if (status >= 500 || status < 0) throw IOException("HTTP $status")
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
        connection.disconnect()
    }
}

// Serialize on an IO worker. Rename before sending so process death after a
// successful POST still leaves the exact filtered request with its original key.
internal class Outbox(
    private val directory: File,
    private val key: String,
    private val endpoint: String,
    private val scope: CoroutineScope,
    private val transport: (String, File) -> String = ::send,
) {
    private val destination = UUID.nameUUIDFromBytes("$key\u0000$endpoint".toByteArray()).toString()
    private var timer: Job? = null
    private var backoff = 10000L

    @Synchronized
    fun submit(report: Report): Delivery {
        val folder = File(directory, destination)
        folder.mkdirs()
        val id = UUID.randomUUID().toString()
        val temp = File(folder, "$id.tmp")
        val request = File(folder, "$id.upload")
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

    private fun schedule() {
        if (timer != null) return
        val wait = backoff
        backoff = (wait * 2).coerceAtMost(3600000L)
        timer = scope.launch {
            delay(wait)
            retry()
        }
    }

    @Synchronized
    fun retry(now: Long = System.currentTimeMillis()) {
        timer?.cancel()
        timer = null
        for (folder in directory.listFiles().orEmpty()) {
            for (file in folder.listFiles().orEmpty()) {
                if (now - file.lastModified() >= WEEK) {
                    file.delete()
                } else if (folder.name == destination && file.extension == "upload") {
                    try {
                        deliver(file)
                    } catch (_: Rejected) {
                        // Permanent client error. Continue draining later reports.
                    } catch (_: IOException) {
                        schedule()
                        return
                    }
                }
            }
        }
        backoff = 10000L
    }
}
