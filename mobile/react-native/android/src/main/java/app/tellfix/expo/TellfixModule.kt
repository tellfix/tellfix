package app.tellfix.expo

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import app.tellfix.*
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

class TellfixMaskView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
    init { tellfixMasked = true }
}

private fun JSONObject.string(key: String) = if (isNull(key)) null else getString(key)

private fun JSONObject.identity() = optJSONObject("identity")?.run {
    Identity(string("id"), string("email"), string("name"), string("phone"))
}

private fun JSONObject.fields(): List<ReportField> {
    val fields = getJSONArray("fields")
    return List(fields.length()) { index ->
        fields.getJSONObject(index).run {
            ReportField(getString("label"), getString("value"),
                string("type")?.let { FieldType.valueOf(it.uppercase()) },
                if (isNull("highlight")) null else getBoolean("highlight"))
        }
    }
}

internal fun Report.edited(edits: JSONObject): Report {
    val errors = edits.getJSONArray("consoleErrors")
    return copy(
        text = edits.getString("text"),
        fields = edits.fields(),
        events = events.takeIf { edits.optBoolean("keepEvents", true) },
        crash = crash.takeIf { edits.optBoolean("keepCrash", true) },
        video = video.takeIf { edits.optBoolean("keepVideo", true) },
        audio = audio.takeIf { edits.getBoolean("keepAudio") },
        metadata = metadata.copy(
            title = edits.getString("title"), url = edits.getString("url"),
            identity = edits.identity(), consoleErrors = List(errors.length()) { errors.getString(it) },
        ),
    )
}

class TellfixModule : Module() {
    private val waiting = mutableMapOf<String, CompletableDeferred<String?>>()
    private var client: Client? = null

    override fun definition() = ModuleDefinition {
        Name("Tellfix")
        Events("beforeSend")
        View(TellfixMaskView::class) { GroupView<TellfixMaskView> {} }
        AsyncFunction("dispatch") { action: String, json: String ->
            dispatch(action, JSONObject(json))
        }.runOnQueue(Queues.MAIN)
        OnDestroy { Handler(Looper.getMainLooper()).post { stop() } }
    }

    private fun stop() {
        if (client != null && Tellfix.client === client) Tellfix.stop()
        client = null
        waiting.values.forEach { it.complete(null) }
        waiting.clear()
    }

    private fun dispatch(action: String, args: JSONObject): Boolean {
        when (action) {
            "start" -> {
                // Check this before stopping a client that works.
                val endpoint = args.string("endpoint")
                require(endpoint == null || Uri.parse(endpoint).host != null) {
                    "Tellfix endpoint is not a full URL: $endpoint"
                }
                stop()
                val app = appContext.reactContext?.applicationContext as Application
                val options = TellfixOptions(
                    trigger = Trigger.valueOf(args.optString("trigger", "shake").uppercase()),
                    optIn = args.optBoolean("optIn"),
                    voiceNotes = args.optBoolean("voiceNotes", true),
                    trail = args.optBoolean("trail"),
                    crashContext = args.optBoolean("crashContext"),
                    crashPrompt = args.optBoolean("crashPrompt"),
                    replay = args.optInt("replaySeconds").let { if (it > 0) Replay.Rolling(it) else Replay.Off },
                    endpoint = endpoint ?: TellfixOptions().endpoint,
                    sdk = Sdk("tellfix-react-native", "0.1.0"),
                )
                Tellfix.start(app, args.getString("projectKey"), options)
                client = Tellfix.client
                // A JS bundle typically starts after the activity's first onResume.
                appContext.currentActivity?.let { activity ->
                    if ((activity as? LifecycleOwner)?.lifecycle?.currentState == Lifecycle.State.RESUMED) {
                        Tellfix.attach(activity)
                    }
                }
                val version = args.getString("version")
                Tellfix.beforeSend { original ->
                    val info = original.metadata
                    val report = original.copy(metadata = info.copy(userAgent = "${info.userAgent} React Native/$version"))
                    if (args.optBoolean("filter")) filter(report) else report
                }
            }
            "stop" -> stop()
            "identify" -> Tellfix.identify(args.identity())
            "setFields" -> Tellfix.setFields(args.fields())
            "setScreen" -> Tellfix.setScreen(args.string("screen"))
            "log" -> Tellfix.log(args.getString("message"), LogLevel.valueOf(args.getString("level").uppercase()))
            "clearLogs" -> Tellfix.clearLogs()
            "open" -> Tellfix.open(args.string("kind")?.let { Kind.valueOf(it.uppercase()) })
            "dismiss" -> Tellfix.dismiss()
            "enable" -> Tellfix.enable()
            "disable" -> Tellfix.disable()
            "isEnabled" -> return Tellfix.isEnabled
            "handleUrl" -> return Tellfix.handle(Uri.parse(args.getString("url")))
            "reply" -> waiting.remove(args.getString("id"))?.complete(args.string("result"))
            else -> return false
        }
        return true
    }

    private suspend fun filter(report: Report): Report? {
        val id = UUID.randomUUID().toString()
        val reply = CompletableDeferred<String?>()
        waiting[id] = reply
        try {
            sendEvent("beforeSend", mapOf("id" to id, "json" to report.encode(""), "hasAudio" to (report.audio != null),
                "hasEvents" to (report.events != null), "hasCrash" to (report.crash != null), "hasVideo" to (report.video != null)))
            // A null reply vetoes delivery. A missing reply times out independently of JS.
            val edits = withTimeoutOrNull(3000) { reply.await() ?: return@withTimeoutOrNull "" } ?: return report
            if (edits.isEmpty()) return null
            return runCatching { report.edited(JSONObject(edits)) }.getOrNull()
        } finally {
            waiting.remove(id)
        }
    }
}
