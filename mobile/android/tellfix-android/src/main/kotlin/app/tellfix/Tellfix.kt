package app.tellfix

import android.app.Activity
import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.hardware.*
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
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
        val visible = client?.stop().orEmpty()
        reference = WeakReference(Client(application, projectKey, options).also { it.start(visible) })
    }

    /** A runtime started from an already resumed Activity misses its first callback. */
    fun attach(activity: Activity) {
        if (!activity.isFinishing && !activity.isDestroyed) client?.onActivityResumed(activity)
    }

    fun stop() {
        client?.stop()
        reference.clear()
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

/** Sits on the decor view, so it keeps itself clear of the system bars. */
@android.annotation.SuppressLint("ViewConstructor", "AppCompatCustomView")
internal class FloatingButton(context: Context) : Button(context), ViewTreeObserver.OnGlobalLayoutListener {
    init {
        setOnApplyWindowInsetsListener { _, insets ->
            onGlobalLayout()
            insets
        }
    }

    // The decor view consumes the bars when it fits content inside them, and
    // then this view is passed none. The root insets always have them.
    override fun onGlobalLayout() {
        clear(rootWindowInsets?.safe() ?: return)
    }

    fun clear(bars: Rect) {
        translationY = -bars.bottom.toFloat()
        translationX = (if (layoutDirection == View.LAYOUT_DIRECTION_RTL) bars.left else -bars.right).toFloat()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnGlobalLayoutListener(this)
        onGlobalLayout()
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnGlobalLayoutListener(this)
        super.onDetachedFromWindow()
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

    /** A report whose activity is being recreated, and that activity's class. */
    private var kept: Pair<Class<out Activity>, Draft>? = null

    fun start(visible: List<Activity> = emptyList()) {
        app.registerActivityLifecycleCallbacks(this)
        resumed.addAll(visible)
        refresh()
        io.launch {
            Voice.sweep(app.cacheDir)
            queue.retry()
        }
    }

    /** Returns the resumed activities, for a client that takes over. */
    fun stop(): List<Activity> {
        app.unregisterActivityLifecycleCallbacks(this)
        val visible = resumed.toList()
        resumed.clear()
        close()
        scope.cancel()
        io.cancel()
        return visible
    }

    override fun onActivityResumed(activity: Activity) {
        if (activity in resumed) return
        resumed.add(activity)
        val (host, draft) = kept ?: return refresh()
        kept = null
        if (host == activity.javaClass && !activity.isFinishing) show(activity, draft)
        refresh()
    }
    override fun onActivityPaused(activity: Activity) {
        resumed.remove(activity)
        cancelOpening()
        refresh()
    }
    override fun onActivityStopped(activity: Activity) {
        flow?.takeIf { it.host === activity }?.cancelRecording()
    }
    override fun onActivityDestroyed(activity: Activity) {
        val open = flow?.takeIf { it.host === activity } ?: return
        close()
        // Rotation, dark mode, font size: the person is still in the form.
        if (activity.isChangingConfigurations) kept = activity.javaClass to open.draft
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
                button = FloatingButton(activity).apply {
                    feedbackStyle(primary = true)
                    setText(R.string.tellfix_feedback)
                    contentDescription = "Report feedback"
                    setOnClickListener { open() }
                    root.addView(this, params)
                }
            }
        }
    }

    fun close() {
        cancelOpening()
        kept = null
        flow?.dismiss()
        flow = null
        refresh()
    }

    // A coroutine cancelled before its first step never reaches its finally.
    private fun cancelOpening() {
        opening?.cancel()
        opening = null
    }

    private fun show(activity: Activity, draft: Draft) {
        val dialog = Flow(activity, this, draft)
        flow = dialog
        dialog.setOnDismissListener {
            if (flow === dialog) {
                flow = null
                refresh()
            }
        }
        dialog.open()
    }

    fun open(kind: Kind? = null, screenshot: Bitmap? = null) {
        val activity = resumed.lastOrNull() ?: return
        if (flow != null || opening != null || activity.isFinishing) return
        opening = scope.launch {
            val job = coroutineContext.job
            try {
                refresh()
                val root = activity.window.decorView
                if (!root.afterDraw() || root.width == 0 || root.height == 0) return@launch
                val image = if (kind == Kind.FEATURE || activity.protectedScreen()) null else try {
                    activity.capture { screenshot ?: provider?.invoke() }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                ensureActive()
                if (activity !== resumed.lastOrNull() || activity.isFinishing || activity.isDestroyed) return@launch
                val info = activity.metadata(title, url, options.sdk).copy(identity = identity, consoleErrors = logs.snapshot())
                show(activity, Draft(info, fields, image, kind))
            } finally {
                if (opening === job) {
                    opening = null
                    refresh()
                }
            }
        }
    }

    /** Runs here rather than in the form, so closing it or rotating cannot stop a report on its way out. */
    fun send(draft: Draft) {
        draft.sending = true
        draft.problem = null
        scope.launch {
            val delivery = try {
                submit(draft.report())
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                draft.problem = e.message ?: "Could not send feedback."
                null
            }
            draft.sending = false
            draft.delivery = delivery
            flow?.takeIf { it.draft === draft }?.sent()
            if (delivery != null) result?.invoke(delivery)
        }
    }

    suspend fun submit(report: Report): Delivery {
        val hook = filter
        val clean = if (hook == null) report else hook(report) ?: return Delivery.Dropped
        return withContext(Dispatchers.IO) { queue.submit(clean) }
    }
}
