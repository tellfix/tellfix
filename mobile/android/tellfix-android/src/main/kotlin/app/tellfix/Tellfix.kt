package app.tellfix

import android.app.Activity
import android.app.Application
import android.graphics.Bitmap
import android.hardware.*
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import kotlinx.coroutines.*
import java.io.File
import java.lang.ref.WeakReference

/** Start once from Application.onCreate. Use the main thread except for log. */
object Tellfix {
    // The Application owns the registered lifecycle callbacks until stop().
    @Volatile private var reference = WeakReference<Client>(null)
    internal val client: Client? get() = reference.get()

    fun start(application: Application, projectKey: String, options: TellfixOptions = TellfixOptions()) {
        client?.stop()
        reference = WeakReference(Client(application, projectKey, options).also { it.start() })
    }

    fun identify(identity: Identity?) { client?.identity = identity }
    fun setFields(fields: List<ReportField>) { client?.fields = fields.toList() }
    fun setScreen(title: String?, url: String? = null) {
        client?.title = title
        client?.url = url
    }
    fun clearLogs() { client?.logs?.clear() }
    fun log(message: String, level: LogLevel = LogLevel.ERROR, throwable: Throwable? = null) {
        client?.logs?.add("[${level.name.lowercase()}] $message" + (throwable?.let { "\n${it.stackTraceToString()}" } ?: ""))
    }

    fun beforeSend(hook: (suspend (Report) -> Report?)?) { client?.filter = hook }
    fun onResult(handler: ((Delivery) -> Unit)?) { client?.result = handler }
    fun setScreenshotProvider(provider: (suspend () -> Bitmap?)?) { client?.provider = provider }
    fun open(kind: Kind? = null, screenshot: Bitmap? = null) { client?.open(kind, screenshot) }
    fun dismiss() { client?.close() }

    val isEnabled: Boolean get() = client?.enabled == true
    fun enable() { client?.enabled = true }
    fun disable() { client?.enabled = false }
    fun handle(uri: Uri): Boolean {
        if (client == null || !uri.isHierarchical) return false
        when (uri.getQueryParameter("tellfix")) {
            "on" -> enable()
            "off" -> disable()
            else -> return false
        }
        return true
    }
}

internal class Logs {
    private val lines = ArrayDeque<String>()
    @Synchronized fun add(line: String) {
        if (lines.size == 20) lines.removeFirst()
        lines.addLast(line.clip(4000))
    }
    @Synchronized fun snapshot() = lines.toList()
    @Synchronized fun clear() = lines.clear()
}

internal class Shake(private val open: () -> Unit) : SensorEventListener {
    private var last = 0L
    private var hits = 0
    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    override fun onSensorChanged(event: SensorEvent) {
        sample(event.timestamp / 1000000, event.values)
    }

    fun sample(ms: Long, acceleration: FloatArray) {
        if (acceleration.sumOf { (it * it).toDouble() } < 22 * 22 || ms - last < 100) return
        if (ms - last > 550) hits = 0
        last = ms
        if (++hits >= 3) {
            hits = 0
            open()
        }
    }
}

internal class Client(
    private val app: Application,
    private val key: String,
    val options: TellfixOptions,
) : Application.ActivityLifecycleCallbacks {
    private val prefs = app.getSharedPreferences("app.tellfix.enabled", 0)
    var enabled: Boolean
        get() = prefs.getBoolean(key, !options.optIn)
        set(value) {
            prefs.edit().putBoolean(key, value).apply()
            refresh()
        }

    var identity: Identity? = null
    var fields = emptyList<ReportField>()
    val logs = Logs()
    var title: String? = null
    var url: String? = null
    var provider: (suspend () -> Bitmap?)? = null
    var filter: (suspend (Report) -> Report?)? = null
    var result: ((Delivery) -> Unit)? = null

    private val scope = MainScope()
    private val io = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue = Outbox(File(app.noBackupFilesDir, "tellfix"), key, options.endpoint, io)
    private val sensors = app.getSystemService(SensorManager::class.java)
    private val shake = Shake { if (enabled && options.trigger == Trigger.SHAKE) open() }
    private val resumed = mutableListOf<Activity>()
    private var button: Button? = null
    private var flow: Flow? = null
    private var opening: Job? = null

    fun start() {
        app.registerActivityLifecycleCallbacks(this)
        io.launch { queue.retry() }
    }

    fun stop() {
        app.unregisterActivityLifecycleCallbacks(this)
        resumed.clear()
        close()
        scope.cancel()
        io.cancel()
    }

    override fun onActivityResumed(activity: Activity) {
        resumed.add(activity)
        refresh()
    }
    override fun onActivityPaused(activity: Activity) {
        resumed.remove(activity)
        opening?.cancel()
        refresh()
    }
    override fun onActivityStopped(activity: Activity) {
        flow?.takeIf { it.host === activity }?.cancelRecording()
    }
    override fun onActivityDestroyed(activity: Activity) {
        if (flow?.host === activity) close()
    }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit

    private fun refresh() {
        button?.let { (it.parent as? ViewGroup)?.removeView(it) }
        button = null
        sensors?.unregisterListener(shake)
        val activity = resumed.lastOrNull() ?: return
        if (!enabled || flow != null || opening != null) return
        when (options.trigger) {
            Trigger.MANUAL -> Unit
            Trigger.SHAKE -> sensors?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let {
                sensors.registerListener(shake, it, SensorManager.SENSOR_DELAY_UI)
            }
            Trigger.BUTTON -> {
                val root = activity.window.decorView as? FrameLayout ?: return
                val params = FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.END)
                val margin = (16 * activity.resources.displayMetrics.density).toInt()
                params.setMargins(margin, margin, margin, margin)
                button = Button(activity).apply {
                    feedbackStyle(primary = true)
                    setText(R.string.tellfix_feedback)
                    contentDescription = "Report feedback"
                    setOnClickListener { open() }
                    setOnApplyWindowInsetsListener { _, insets ->
                        val safe = insets.safe()
                        translationY = -safe.bottom.toFloat()
                        translationX = (safe.left - safe.right).toFloat()
                        insets
                    }
                    root.addView(this, params)
                    requestApplyInsets()
                }
            }
        }
    }

    fun close() {
        opening?.cancel()
        flow?.dismiss()
        flow = null
        refresh()
    }

    fun open(kind: Kind? = null, screenshot: Bitmap? = null) {
        val activity = resumed.lastOrNull() ?: return
        if (flow != null || opening != null || activity.isFinishing) return
        opening = scope.launch(start = CoroutineStart.LAZY) {
            try {
                refresh()
                val root = activity.window.decorView
                if (!root.afterDraw() || root.width == 0 || root.height == 0) return@launch
                val image = if (kind == Kind.FEATURE || activity.protectedScreen()) null else try {
                    activity.capture(screenshot ?: provider?.invoke())
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                ensureActive()
                if (activity !== resumed.lastOrNull() || activity.isFinishing || activity.isDestroyed) return@launch
                val info = activity.metadata(title, url, options.sdk).copy(identity = identity, consoleErrors = logs.snapshot())
                val dialog = Flow(activity, this@Client, info, fields, image)
                flow = dialog
                dialog.setOnDismissListener {
                    if (flow === dialog) {
                        flow = null
                        refresh()
                    }
                }
                dialog.show(kind)
            } finally {
                opening = null
                refresh()
            }
        }
        opening?.start()
    }

    suspend fun submit(report: Report): Delivery {
        val hook = filter
        val clean = if (hook == null) report else hook(report) ?: return Delivery.Dropped
        return withContext(Dispatchers.IO) { queue.submit(clean) }
    }
}
