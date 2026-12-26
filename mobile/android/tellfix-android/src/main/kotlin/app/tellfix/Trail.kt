package app.tellfix

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.os.Build
import android.util.AtomicFile
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

private const val DAY = 86_400_000L
internal data class Exit(val time: Long, val reason: Int, val description: String?, val trace: String = "") {
    fun context(): JSONObject? {
        val label = when (reason) {
            ApplicationExitInfo.REASON_CRASH -> "REASON_CRASH"
            ApplicationExitInfo.REASON_CRASH_NATIVE -> "REASON_CRASH_NATIVE"
            ApplicationExitInfo.REASON_ANR -> "REASON_ANR"
            else -> return null
        }
        return JSONObject().put("time", time).put("kind", if (label == "REASON_ANR") "anr" else "crash")
            .put("reason", listOfNotNull(label, description).joinToString(": ").clip(1000))
            .put("stack", trace.clip(150_000))
    }
}

internal fun Application.lastExit(): Exit? {
    if (Build.VERSION.SDK_INT < 30) return null
    val record = getSystemService(ActivityManager::class.java)
        ?.getHistoricalProcessExitReasons(packageName, 0, 0)
        ?.firstOrNull { it.processName == Application.getProcessName() } ?: return null
    // Native tombstones are binary. Only ANRs supply a plain text trace.
    val trace = if (record.reason == ApplicationExitInfo.REASON_ANR) runCatching {
        record.traceInputStream?.bufferedReader()?.use {
            val chars = CharArray(150_000)
            var n = 0
            while (n < chars.size) {
                val count = it.read(chars, n, chars.size - n)
                if (count <= 0) break
                n += count
            }
            String(chars, 0, n)
        }
    }.getOrNull() else null
    return Exit(record.timestamp, record.reason, record.description, trace.orEmpty())
}

internal class Trail {
    private val items = ArrayDeque<JSONObject>()
    private var pending: JSONObject? = null
    private var before = JSONArray()
    private val launched = System.currentTimeMillis()

    @Synchronized fun add(type: String, vararg fields: Pair<String, Any?>, now: Long = System.currentTimeMillis()) {
        val item = JSONObject().put("type", type).put("time", now)
        for ((key, value) in fields) item.put(key, if (value is String) value.clip(400) else value)
        val last = items.lastOrNull()
        if (last != null && last.getString("type") == type && now - last.getLong("time") in 0..1499 &&
            (type == "scroll" && item.optString("direction") == last.optString("direction") ||
                type == "input" && item.optString("field") == last.optString("field"))) items.removeLast()
        items.addLast(item)
        prune(now)
    }

    private fun prune(now: Long) {
        items.removeAll { now - it.getLong("time") !in 0..300_000 }
        while (items.size > 200) items.removeFirst()
        if (pending?.let { now - it.getLong("time") !in 0..DAY } == true) consume()
    }

    @Synchronized fun clearLogs() {
        items.removeAll { it.optString("type") == "log" }
        for (i in before.length() - 1 downTo 0) if (before.getJSONObject(i).optString("type") == "log") before.remove(i)
    }

    @Synchronized fun consume() {
        before = JSONArray()
        pending = null
    }

    @Synchronized fun restore(saved: JSONObject, exit: Exit?, now: Long) {
        pending = saved.optJSONObject("pending")
        before = saved.optJSONArray("before") ?: JSONArray()
        val context = exit?.context()
        if (exit != null && context != null && exit.time in saved.getLong("launched")..now && now - exit.time <= DAY) {
            pending = context.put("appVersion", saved.getString("version")).put("build", saved.getString("build"))
            before = saved.getJSONArray("items")
        }
        prune(now)
    }

    @Synchronized fun checkpoint(version: String, build: String, now: Long): JSONObject {
        prune(now)
        return JSONObject().put("launched", launched).put("items", JSONArray(items.toList()))
            .put("version", version).put("build", build).put("pending", pending).put("before", before)
    }

    @Synchronized fun snapshot(now: Long, trail: Boolean): Pair<ByteArray?, ByteArray?> {
        prune(now)
        fun relative(item: JSONObject) = JSONObject(item.toString()).apply {
            put("at", now - getLong("time"))
            remove("time")
        }
        val crash = pending?.let { relative(it).toString().toByteArray() }
        if (!trail) return null to crash
        val events = JSONArray()
        val prior = pending?.getLong("time")?.let { end ->
            (0 until before.length()).map { before.getJSONObject(it) }.filter { end - it.getLong("time") in 0..300_000 }
        }.orEmpty().takeLast(200)
        for (item in prior + items.takeLast(200 - prior.size)) events.put(relative(item))
        return JSONObject().put("v", 1).put("events", events).toString().toByteArray() to crash
    }
}

// One ordered writer per process, including opt-out deletions and immediate restarts.
private val journalIO = Dispatchers.IO.limitedParallelism(1)
internal class Journal(val app: Application, key: String, endpoint: String) {
    // Each process has its own steps and its own exit record.
    private val process = if (Build.VERSION.SDK_INT >= 28) Application.getProcessName() else app.packageName
    private val file = AtomicFile(File(app.noBackupFilesDir,
        "tellfix-${UUID.nameUUIDFromBytes("$key\u0000$endpoint\u0000$process".toByteArray())}.json"))
    private var written: ByteArray? = null
    private val worker = CoroutineScope(SupervisorJob() + journalIO)
    private var timer: Job? = null
    fun clear() {
        stop()
        worker.launch {
            written = null
            file.delete()
        }
    }
    fun stop() { timer?.cancel(); restored.complete(Unit) }
    private var restored = CompletableDeferred(Unit)
    suspend fun awaitRestore() = restored.await()

    fun start(trail: Trail, includeSteps: Boolean, ready: () -> Unit) {
        val loaded = CompletableDeferred<Unit>()
        restored = loaded
        worker.launch {
            runCatching {
                // Left by a key or endpoint the app no longer uses, and expired.
                val old = System.currentTimeMillis() - DAY
                app.noBackupFilesDir.listFiles { found -> found.name.startsWith("tellfix-") &&
                    found.name.endsWith(".json") && found.lastModified() < old && found != file.baseFile }
                    ?.forEach { it.delete() }
            }
            runCatching {
                val saved = JSONObject(String(file.readFully()))
                if (!includeSteps) {
                    saved.put("items", JSONArray())
                    saved.remove("before")
                }
                trail.restore(saved, runCatching { app.lastExit() }.getOrNull(), System.currentTimeMillis())
            }
            loaded.complete(Unit)
            save(trail)
            withContext(Dispatchers.Main) { ready() }
        }
    }
    fun watch(trail: Trail) {
        timer?.cancel()
        timer = worker.launch {
            while (isActive) {
                save(trail)
                delay(4000)
            }
        }
    }
    /** Nothing more happens in the background, so there is nothing to poll for. */
    fun rest(trail: Trail) {
        timer?.cancel()
        flush(trail)
    }
    fun flush(trail: Trail) { worker.launch { save(trail) } }

    private fun save(trail: Trail) {
        runCatching {
            val info = app.packageManager.packageInfoCompat(app.packageName, 0)
            val build = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            val data = trail.checkpoint(info.versionName?.clip(50)?.ifBlank { "0" } ?: "0", build.toString(),
                System.currentTimeMillis()).toString().toByteArray()
            if (written?.contentEquals(data) == true) return
            val out = file.startWrite()
            try {
                out.write(data)
                file.finishWrite(out)
                written = data
            } catch (e: Exception) { file.failWrite(out) }
        }
    }
}
