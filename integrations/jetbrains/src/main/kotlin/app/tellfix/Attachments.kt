package app.tellfix

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.awt.image.BufferedImage
import java.io.IOException
import java.util.zip.GZIPInputStream
import javax.imageio.ImageIO
import javax.imageio.stream.MemoryCacheImageInputStream

// Only raster images. Read dimensions before allocating the pixel buffer and
// subsample large screens to keep even a highly compressed image small.
internal fun screenshot(bytes: ByteArray): BufferedImage? {
    val format = when {
        bytes.take(4) == listOf<Byte>(-119, 80, 78, 71) -> "png"
        bytes.take(3) == listOf<Byte>(-1, -40, -1) -> "jpeg"
        bytes.size >= 12 && bytes.decodeToString(0, 4) == "RIFF" && bytes.decodeToString(8, 12) == "WEBP" -> "webp"
        else -> return null
    }
    val reader = ImageIO.getImageReadersByFormatName(format).asSequence().firstOrNull() ?: return null
    try {
        MemoryCacheImageInputStream(bytes.inputStream()).use {
            reader.input = it
            val width = reader.getWidth(0)
            val height = reader.getHeight(0)
            if (width !in 1..16384 || height !in 1..16384 || width * height > 40_000_000) return null
            val scale = maxOf(1, (width + 999) / 1000, (height + 1999) / 2000)
            return reader.read(0, reader.defaultReadParam.apply { setSourceSubsampling(scale, scale, 0, 0) })
        }
    } catch (_: IOException) {
        return null
    } catch (_: RuntimeException) {
        return null
    } finally {
        reader.dispose()
    }
}

private const val MAX_LOG = 8 * 1024 * 1024

// Derive short control names from rrweb snapshots and DOM additions. Never
// render the DOM or use input values. Iterate even deeply nested snapshots.
private fun MutableMap<String, String>.indexControls(root: JsonObject) {
    val pending = ArrayDeque<JsonObject>()
    pending.add(root)
    while (pending.isNotEmpty() && size < 20_000) {
        val node = pending.removeLast()
        val tag = node.str("tagName")
        if (tag == "script" || tag == "style") continue
        val children = node.items("childNodes").filter { it.isJsonObject }.map { it.asJsonObject }
        pending.addAll(children)
        if (tag.isBlank()) continue
        val attributes = node.obj("attributes")
        val label = attributes.str("aria-label").ifBlank { attributes.str("placeholder") }
            .ifBlank { attributes.str("title") }.ifBlank {
                if (tag in listOf("button", "a", "label")) {
                    children.firstOrNull { it.str("type") == "3" }?.str("textContent").orEmpty()
                } else ""
            }
        val name = label.trim().take(60)
        put(node.str("id"), if (name.isBlank()) tag else "$tag “$name”")
    }
}

private fun actions(bytes: ByteArray, native: Boolean): List<Pair<Long, String>> {
    val stream = if (bytes.take(2) == listOf<Byte>(31, -117)) GZIPInputStream(bytes.inputStream()) else bytes.inputStream()
    val log = stream.use { it.readNBytes(MAX_LOG + 1) }
    if (log.size > MAX_LOG) return emptyList()
    val parsed = JsonParser.parseString(log.decodeToString())
    val events = if (parsed.isJsonArray) parsed.asJsonArray else parsed.asJsonObject.items("events")
    val steps = mutableListOf<Pair<Long, String>>()
    val controls = mutableMapOf<String, String>()
    for (event in events) {
        if (!event.isJsonObject) continue
        val item = event.asJsonObject
        val data = item.obj("data")
        val label = if (native) {
            when (item.str("type")) {
                "launch" -> "Started the app"
                "screen" -> "Opened ${item.str("name")}"
                "tap" -> "Tapped ${item.str("label").ifBlank { item.str("id").ifBlank { item.str("element") } }}"
                "input" -> "Typed in ${item.str("field")}"
                "scroll" -> "Scrolled ${item.str("direction")}"
                else -> continue
            }
        } else when (item.str("type")) {
            "2" -> {
                controls.clear()
                controls.indexControls(data.obj("node"))
                continue
            }
            "4" -> "Opened ${data.str("href")}"
            "3" -> when (data.str("source")) {
                "0" -> {
                    for (add in data.items("adds")) {
                        if (add.isJsonObject) controls.indexControls(add.asJsonObject.obj("node"))
                    }
                    continue
                }
                "2" -> {
                    val click = when (data.str("type")) {
                        "2" -> "Clicked"
                        "3" -> "Right-clicked"
                        "4" -> "Double-clicked"
                        else -> continue
                    }
                    controls[data.str("id")]?.let { "$click $it" } ?: "$click at (${data.str("x")}, ${data.str("y")})"
                }
                "3" -> "Scrolled to ${data.str("y")}px"
                "4" -> "Resized to ${data.str("width")} × ${data.str("height")}"
                "5" -> "Typed in " + (controls[data.str("id")] ?: "field #${data.str("id")}")
                else -> continue
            }
            else -> continue
        }
        val at = if (native) -(item.str("at").toLongOrNull() ?: 0) else item.str("timestamp").toLongOrNull() ?: 0
        if (steps.lastOrNull()?.second != label) steps.add(at to label.take(300))
        if (steps.size == 200) break
    }
    return steps
}

internal fun timeline(meta: JsonObject, log: ByteArray?, native: Boolean = false): List<String> {
    val steps = if (log == null) emptyList() else try {
        actions(log, native)
    } catch (_: IOException) {
        emptyList()
    } catch (_: RuntimeException) {
        emptyList()
    }
    val trail = listOf("requests", "console").flatMap { key ->
        meta.items(key).filter { it.isJsonObject }.map {
            val entry = it.asJsonObject
            val line = if (key == "requests") {
                "${entry.str("method")} ${entry.str("url")} ${entry.str("status").ifBlank { entry.str("failed") }}"
            } else "console.${entry.str("level")} · ${entry.str("text")}"
            (entry.str("at").toLongOrNull() ?: 0) to line.take(300)
        }
    }
    return (steps + trail).sortedBy { it.first }.take(200).mapIndexed { i, (_, line) -> "${i + 1}. $line" }
}
