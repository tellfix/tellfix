package app.tellfix.flutter

import android.app.Activity
import android.app.Application
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import app.tellfix.*
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout

internal fun Field.native() = ReportField(label, value, type?.let { FieldType.valueOf(it.name) }, highlight)

internal fun options(endpoint: String?, trigger: TellfixTrigger, optIn: Boolean, voiceNotes: Boolean) =
    TellfixOptions(
        trigger = Trigger.valueOf(trigger.name),
        optIn = optIn,
        voiceNotes = voiceNotes,
        endpoint = endpoint ?: TellfixOptions().endpoint,
        sdk = Sdk("tellfix-flutter", "0.1.0"),
    )

class TellfixPlugin : FlutterPlugin, ActivityAware, TellfixHost {
    private lateinit var application: Application
    private lateinit var frames: TellfixFrames
    private var activity: Activity? = null

    // A background engine detaching must not stop the foreground client.
    private companion object {
        var owner: TellfixPlugin? = null
    }

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        application = binding.applicationContext as Application
        frames = TellfixFrames(binding.binaryMessenger)
        TellfixHost.setUp(binding.binaryMessenger, this)
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        TellfixHost.setUp(binding.binaryMessenger, null)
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

    private fun attachIfResumed() {
        val host = activity ?: return
        if ((host as? LifecycleOwner)?.lifecycle?.currentState == Lifecycle.State.RESUMED) {
            Tellfix.attach(host)
        }
    }

    override fun start(projectKey: String, endpoint: String?, trigger: TellfixTrigger,
                       optIn: Boolean, voiceNotes: Boolean, runtime: String) {
        Tellfix.start(application, projectKey, options(endpoint, trigger, optIn, voiceNotes))
        owner = this
        attachIfResumed()
        Tellfix.setScreenshotProvider {
            // Only an explicit null (no scope) may fall back to native capture.
            // Client.open treats provider exceptions as a protected screenshot.
            try {
                withTimeout(5000) { frames.capture() }?.let {
                    checkNotNull(BitmapFactory.decodeByteArray(it, 0, it.size))
                }
            } catch (error: TimeoutCancellationException) {
                throw IllegalStateException("Flutter screenshot timed out", error)
            }
        }
        Tellfix.beforeSend { report ->
            report.copy(metadata = report.metadata.copy(userAgent = "${report.metadata.userAgent} $runtime"))
        }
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
