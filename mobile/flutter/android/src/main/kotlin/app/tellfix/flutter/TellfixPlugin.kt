package app.tellfix.flutter

import android.app.Activity
import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import app.tellfix.*
import io.flutter.embedding.android.FlutterView
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import kotlin.math.roundToInt

internal fun Field.native() = ReportField(label, value, type?.let { FieldType.valueOf(it.name) }, highlight)

internal fun options(endpoint: String?, trigger: TellfixTrigger, optIn: Boolean, voiceNotes: Boolean) =
    TellfixOptions(
        trigger = Trigger.valueOf(trigger.name),
        optIn = optIn,
        voiceNotes = voiceNotes,
        endpoint = endpoint ?: TellfixOptions().endpoint,
        sdk = Sdk("tellfix-flutter", "0.1.0"),
    )

private fun View.flutterView(): View? = when (this) {
    is FlutterView -> this
    is ViewGroup -> (0 until childCount).firstNotNullOfOrNull { getChildAt(it).flutterView() }
    else -> null
}

/** Flutter's picture at [area] of a window. The SDK stretches what it is given over the whole window. */
internal fun Bitmap.placed(area: Rect, width: Int, height: Int): Bitmap {
    if (area.isEmpty || area == Rect(0, 0, width, height)) return this
    val scale = this.width.toFloat() / area.width()
    return Bitmap.createBitmap((width * scale).roundToInt(), (height * scale).roundToInt(), Bitmap.Config.ARGB_8888).also {
        val canvas = Canvas(it)
        canvas.drawColor(Color.BLACK)
        canvas.drawBitmap(this, area.left * scale, area.top * scale, null)
    }
}

class TellfixPlugin : FlutterPlugin, ActivityAware, TellfixHost {
    private lateinit var application: Application
    private lateinit var frames: TellfixFrames
    private var activity: Activity? = null

    // A background engine detaching must not stop the foreground client.
    private companion object {
        var owner: TellfixPlugin? = null
        val plugins = mutableSetOf<TellfixPlugin>()
    }

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        application = binding.applicationContext as Application
        frames = TellfixFrames(binding.binaryMessenger)
        TellfixHost.setUp(binding.binaryMessenger, this)
        plugins.add(this)
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        TellfixHost.setUp(binding.binaryMessenger, null)
        plugins.remove(this)
        stop()
    }

    override fun onAttachedToActivity(binding: ActivityPluginBinding) {
        activity = binding.activity
        if (owner === this) attachIfResumed()
    }

    override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) =
        onAttachedToActivity(binding)
    override fun onDetachedFromActivityForConfigChanges() = onDetachedFromActivity()
    override fun onDetachedFromActivity() { activity = null }

    private fun resumedActivity() = activity?.takeIf {
        (it as? LifecycleOwner)?.lifecycle?.currentState == Lifecycle.State.RESUMED
    }

    private fun attachIfResumed() {
        resumedActivity()?.let { Tellfix.attach(it) }
    }

    // Client.open treats exceptions as a protected screenshot.
    private suspend fun capture(host: Activity): Bitmap? = try {
        withTimeout(5000) { frames.capture() }?.let { png ->
            val image = checkNotNull(BitmapFactory.decodeByteArray(png, 0, png.size))
            val root = host.window.decorView
            val view = root.flutterView() ?: return@let image
            val corner = IntArray(2).also(view::getLocationInWindow)
            image.placed(Rect(corner[0], corner[1], corner[0] + view.width, corner[1] + view.height), root.width, root.height)
        }
    } catch (error: TimeoutCancellationException) {
        throw IllegalStateException("Flutter screenshot timed out", error)
    }

    override fun start(projectKey: String, endpoint: String?, trigger: TellfixTrigger,
                       optIn: Boolean, voiceNotes: Boolean, runtime: String,
                       trail: Boolean, crashContext: Boolean, crashPrompt: Boolean, replaySeconds: Long) {
        Tellfix.start(application, projectKey, options(endpoint, trigger, optIn, voiceNotes).copy(
            trail = trail, crashContext = crashContext, crashPrompt = crashPrompt,
            replay = if (replaySeconds > 0) Replay.Rolling(replaySeconds.coerceAtMost(60).toInt()) else Replay.Off,
        ))
        owner = this
        attachIfResumed()
        Tellfix.setScreenshotProvider {
            // Null asks for native capture: when Flutter has no scope, or when a
            // native activity is in front. Ask the engine that is in front, so
            // a second Flutter screen is never captured without its masks.
            plugins.firstNotNullOfOrNull { plugin -> plugin.resumedActivity()?.let { plugin to it } }
                ?.let { (plugin, host) -> plugin.capture(host) }
        }
        Tellfix.beforeSend { report ->
            report.copy(metadata = report.metadata.copy(userAgent = "${report.metadata.userAgent} $runtime"))
        }
    }

    override fun interaction(x: Double, y: Double, direction: String?) {
        val host = activity ?: return
        if (owner === this) Tellfix.flutterInteraction(host, x, y, direction)
    }

    override fun stop() {
        if (owner === this) {
            Tellfix.stop()
            owner = null
        }
    }

    override fun identify(identity: TellfixIdentity?) =
        Tellfix.identify(identity?.run { Identity(id, email, name, phone) })
    override fun setFields(fields: List<Field>) = Tellfix.setFields(fields.map { it.native() })
    override fun setScreen(screen: String?) = Tellfix.setScreen(screen)
    override fun log(message: String, level: TellfixLogLevel) = Tellfix.log(message, LogLevel.valueOf(level.name))
    override fun clearLogs() = Tellfix.clearLogs()
    override fun open(kind: TellfixKind?) = Tellfix.open(kind?.let { Kind.valueOf(it.name) })
    override fun dismiss() = Tellfix.dismiss()
    override fun enable() = Tellfix.enable()
    override fun disable() = Tellfix.disable()
    override fun isEnabled() = Tellfix.isEnabled
    override fun handleUri(uri: String) = Tellfix.handle(Uri.parse(uri))
}
