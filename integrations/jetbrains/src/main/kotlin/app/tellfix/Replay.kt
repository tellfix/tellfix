package app.tellfix

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.IOException
import java.util.zip.GZIPInputStream

private const val MAX_LOG = 8 * 1024 * 1024
private const val MAX_STEPS = 200

// Scrolls closer together than this are one scroll, as in packages/cli/src/steps.ts.
private const val SCROLL_GAP_MS = 1_500

private val CONTROL_TAGS = setOf("a", "button", "input", "select", "textarea", "summary", "option", "label")
private val CONTROL_ROLES =
    setOf("button", "link", "tab", "menuitem", "checkbox", "radio", "switch", "option", "combobox")
private val FIELD_TAGS = setOf("input", "select", "textarea")

private class Node(
    val tag: String,
    var text: String,
    val attributes: MutableMap<String, String>,
    val parent: String,
) {
    val children = mutableListOf<String>()
    val isControl get() = tag in CONTROL_TAGS || attributes["role"] in CONTROL_ROLES
}

// The page as the log has built it so far, only to name the controls in it.
// Never render it or read an input's value. The log is capped, so its nodes
// are too. Loops, not recursion: a report can nest nodes as deep as it likes.
private class Page {
    private val nodes = HashMap<String, Node>()

    fun reset(root: JsonObject) {
        nodes.clear()
        add(root, "")
    }

    fun change(data: JsonObject) {
        for (removed in data.objects("removes")) remove(removed.str("id"))
        for (added in data.objects("adds")) add(added.obj("node"), added.str("parentId"), added.str("nextId"))
        for (changed in data.objects("texts")) nodes[changed.str("id")]?.text = changed.str("value")
        for (changed in data.objects("attributes")) {
            val node = nodes[changed.str("id")] ?: continue
            for ((name, value) in changed.obj("attributes").entrySet()) {
                if (value.isJsonNull) node.attributes.remove(name)
                else if (value.isJsonPrimitive) node.attributes[name] = value.asString
            }
        }
    }

    // rrweb adds each new node on its own, naming its parent and next sibling.
    private fun add(root: JsonObject, parent: String, next: String = "") {
        val pending = ArrayDeque(listOf(root to parent))
        while (pending.isNotEmpty()) {
            val (raw, under) = pending.removeLast()
            val id = raw.str("id")
            if (id.isBlank()) continue
            val attributes = raw.obj("attributes")
            nodes[id] = Node(raw.str("tagName").lowercase(), raw.str("textContent"),
                attributes.keySet().associateWithTo(mutableMapOf(), attributes::str), under)
            nodes[under]?.children?.let { siblings ->
                val at = if (raw === root) siblings.indexOf(next) else -1
                if (at < 0) siblings.add(id) else siblings.add(at, id)
            }
            // Last first, so they come off the end in order.
            raw.objects("childNodes").asReversed().forEach { pending.add(it to id) }
        }
    }

    private fun remove(id: String) {
        nodes[nodes[id]?.parent]?.children?.remove(id)
        val pending = ArrayDeque(listOf(id))
        while (pending.isNotEmpty()) nodes.remove(pending.removeLast())?.let { pending.addAll(it.children) }
    }

    // The text a person sees in a control, top to bottom.
    private fun words(id: String): String {
        val text = StringBuilder()
        val pending = ArrayDeque(listOf(id))
        while (pending.isNotEmpty() && text.length < 200) {
            val node = nodes[pending.removeLast()] ?: continue
            if (node.tag in listOf("script", "style", "noscript")) continue
            if (node.tag.isBlank()) text.append(' ').append(node.text)
            else if (node.tag == "img") text.append(' ').append(node.attributes["alt"].orEmpty())
            pending.addAll(node.children.asReversed())
        }
        return text.toString()
    }

    // The control a node is part of: a click on a button's icon is a click on
    // the button. Without one, the nearest element.
    fun name(id: String): String? {
        var element: Node? = null
        var at = id
        repeat(8) {
            val node = nodes[at] ?: return element?.tag
            if (node.isControl) {
                val attributes = node.attributes
                val label = sequence {
                    yield(attributes["aria-label"])
                    if (node.tag in FIELD_TAGS) yield(attributes["placeholder"]) else yield(words(at))
                    yield(attributes["title"])
                }.map { it.orEmpty().replace(Regex("\\s+"), " ").trim().take(60) }.firstOrNull(String::isNotBlank)
                return if (label == null) node.tag else "${node.tag} “$label”"
            }
            if (element == null && node.tag.isNotBlank()) element = node
            at = node.parent
        }
        return element?.tag
    }
}

private fun JsonObject.objects(key: String) = items(key).filter { it.isJsonObject }.map { it.asJsonObject }

// `growing`: what is being typed in or scrolled. It goes on in one step until
// something else happens. Everything else is a step each time, so a double
// submit shows as two clicks.
private class Step(val at: Long, val label: String, val growing: String? = null)

private fun webStep(item: JsonObject, page: Page, at: Long): Step? {
    val data = item.obj("data")
    val id = data.str("id")
    return when (item.str("type")) {
        "2" -> null.also { page.reset(data.obj("node")) }
        "4" -> Step(at, "Opened ${data.str("href")}")
        "3" -> when (data.str("source")) {
            "0" -> null.also { page.change(data) }
            "2" -> {
                val click = when (data.str("type")) {
                    "2" -> "Clicked"
                    "3" -> "Right-clicked"
                    "4" -> "Double-clicked"
                    else -> return null
                }
                Step(at, "$click ${page.name(id) ?: "at (${data.str("x")}, ${data.str("y")})"}")
            }
            "3" -> Step(at, "Scrolled to ${data.str("y")}px", "scroll $id")
            "4" -> Step(at, "Resized to ${data.str("width")} × ${data.str("height")}", "resize")
            "5" -> Step(at, "Typed in ${page.name(id) ?: "field #$id"}", "input $id")
            else -> null
        }
        else -> null
    }
}

private fun nativeStep(item: JsonObject, at: Long): Step? = when (item.str("type")) {
    "launch" -> Step(at, "Started the app")
    "screen" -> Step(at, "Opened ${item.str("name")}")
    "tap" -> Step(at, "Tapped ${item.str("label").ifBlank { item.str("id").ifBlank { item.str("element") } }}")
    "input" -> Step(at, "Typed in ${item.str("field")}", "input ${item.str("field")}")
    "scroll" -> Step(at, "Scrolled ${item.str("direction")}", "scroll ${item.str("target")} ${item.str("direction")}")
    "app" -> when (item.str("state")) {
        "background" -> Step(at, "Left the app")
        "foreground" -> Step(at, "Came back to the app")
        else -> null
    }
    "network" -> Step(at, if (item.str("status") == "offline") "Lost the network" else "Network changed to ${item.str("status")}")
    "log" -> Step(at, "log.${item.str("level").ifBlank { "info" }} · ${item.str("message")}")
    else -> null
}

private fun actions(bytes: ByteArray, native: Boolean): List<Pair<Long, String>> {
    val stream = if (bytes.take(2) == listOf<Byte>(31, -117)) GZIPInputStream(bytes.inputStream()) else bytes.inputStream()
    val log = stream.use { it.readNBytes(MAX_LOG + 1) }
    if (log.size > MAX_LOG) return emptyList()
    val parsed = JsonParser.parseString(log.decodeToString())
    val events = if (parsed.isJsonArray) parsed.asJsonArray else parsed.asJsonObject.items("events")
    val steps = mutableListOf<Step>()
    val page = Page()
    var last = 0L
    for (event in events) {
        if (!event.isJsonObject) continue
        val item = event.asJsonObject
        val at = if (native) -(item.str("at").toLongOrNull() ?: 0) else item.str("timestamp").toLongOrNull() ?: 0
        val step = (if (native) nativeStep(item, at) else webStep(item, page, at)) ?: continue
        val previous = steps.lastOrNull()
        val goesOn = step.growing != null && step.growing == previous?.growing &&
            (step.growing.startsWith("input") || at - last < SCROLL_GAP_MS)
        // Where a scroll ended up, at the time it began.
        if (goesOn) steps[steps.lastIndex] = Step(previous!!.at, step.label, step.growing) else steps.add(step)
        last = at
    }
    return steps.map { it.at to it.label.take(300) }
}

internal fun timeline(
    meta: JsonObject,
    log: ByteArray?,
    native: Boolean = false,
    crash: JsonObject = JsonObject(),
): List<String> {
    val steps = if (log == null) emptyList() else try {
        actions(log, native)
    } catch (_: IOException) {
        emptyList()
    } catch (_: RuntimeException) {
        emptyList()
    }
    val trail = listOf("requests", "console").flatMap { key ->
        meta.objects(key).map { entry ->
            val line = if (key == "requests") {
                "${entry.str("method")} ${entry.str("url")} ${entry.str("status").ifBlank { entry.str("failed") }}"
            } else "console.${entry.str("level")} · ${entry.str("text")}"
            (entry.str("at").toLongOrNull() ?: 0) to line.take(300)
        }
    }
    val ended = when (crash.str("kind")) {
        "" -> emptyList()
        "anr" -> listOf("The app stopped responding")
        "hang" -> listOf("The app hung")
        else -> listOf("The app crashed")
    }.map { -(crash.str("at").toLongOrNull() ?: 0) to it }
    // The report is about how it ended, so a long timeline loses its start.
    return (steps + trail + ended).sortedBy { it.first }.takeLast(MAX_STEPS).mapIndexed { i, (_, line) -> "${i + 1}. $line" }
}
