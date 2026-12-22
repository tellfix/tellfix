package app.tellfix

import android.app.Activity
import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.hardware.*
import android.net.Uri
import android.net.ConnectivityManager
import android.net.Network
import android.app.AlertDialog
import android.os.Build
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
        title?.let { client?.trail?.add("screen", "name" to it) }
        client?.url = url
    }
    /** Used by the Flutter scope after checking Dart-side mask bounds. */
    fun flutterInteraction(activity: Activity, x: Double, y: Double, direction: String?) {
        val client = client ?: return
        if (client.options.sdk.name != "tellfix-flutter" || activity.protectedScreen()) return
        if (direction == null) client.trail?.add("tap", "x" to x, "y" to y)
        else client.trail?.add("scroll", "direction" to direction)
    }

    fun clearLogs() { client?.logs?.clear(); client?.trail?.clearLogs() }
    fun log(message: String, level: LogLevel = LogLevel.ERROR, throwable: Throwable? = null) {
        if (!isEnabled) return
        client?.trail?.add("log", "message" to message, "level" to if (level == LogLevel.WARNING) "warn" else level.name.lowercase())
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
            val changed = value != enabled
            // An answer that matches today's default must outlive a new default.
            prefs.edit().putBoolean(key, value).apply()
            if (!changed) return
            if (!value) {
                close()
                logs.clear()
            }
            configure()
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

    private val journal = Journal(app, key, options.endpoint)
    // Android keeps no record of process exits before 11.
    private val diagnostics get() = Build.VERSION.SDK_INT >= 30 && (options.crashContext || options.crashPrompt)
    @Volatile var trail: Trail? = null
        private set
    private val interactions = mutableMapOf<Activity, Interactions>()
    private val connectivity = app.getSystemService(ConnectivityManager::class.java)
    private var network: String? = null
    private val changes = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = changed()
        override fun onLost(network: Network) = changed()
        private fun changed() {
            scope.launch {
                val status = app.network()
                if (status != network) trail?.add("network", "status" to status)
                network = status
            }
        }
    }
    private var context: Trail? = null
    private var prompt: AlertDialog? = null
    private var prompted = false
    private var recording: ReplayBuffer? = null
    private var sampling: Job? = null
    private var background: Job? = null
    private var foreground = false
    private val started = mutableSetOf<Activity>()

    private fun configure() {
        interactions.values.forEach { it.detach() }
        interactions.clear()
        runCatching { connectivity?.unregisterNetworkCallback(changes) }
        prompt?.dismiss()
        prompt = null
        recording = null
        sampling?.cancel()
        trail = null
        context = null
        if (!enabled || !diagnostics) journal.clear()
        if (!enabled) return
        val session = Trail()
        context = session
        if (options.trail) {
            trail = session
            session.add("launch")
            runCatching { connectivity?.registerDefaultNetworkCallback(changes) }
            resumed.forEach { observe(it) }
        }
        if (!diagnostics) return
        journal.start(session, options.trail) { if (context === session) ask() }
        if (started.isNotEmpty()) journal.watch(session)
    }

    private fun ask() {
        val activity = resumed.lastOrNull() ?: return
        if (!options.crashPrompt || prompted || activity.isFinishing || flow != null || opening != null ||
            context?.snapshot(System.currentTimeMillis(), false)?.second == null) return
        prompted = true
        prompt = AlertDialog.Builder(activity)
            .setMessage("The app closed unexpectedly. Tell us what happened?")
            .setPositiveButton("Report") { _, _ -> prompt = null; open(Kind.BUG, crashOnly = true) }
            .setNegativeButton("Dismiss") { _, _ -> prompt = null; discardCrash() }
            .setOnCancelListener { prompt = null; discardCrash() }.show().also { it.setOwnerActivity(activity) }
    }
    private fun discardCrash() {
        context?.let { it.consume(); journal.flush(it) }
    }

    private fun observe(activity: Activity) {
        val steps = trail ?: return
        val name = activity.javaClass.simpleName
        steps.add("screen", "name" to (title ?: name), "class" to name)
        // Flutter masks exist only in Dart. Do not infer its touch targets.
        if (options.sdk.name != "tellfix-flutter") interactions[activity] = Interactions(activity, steps)
    }

    fun record() {
        val mode = options.replay as? Replay.Rolling ?: return
        if (!enabled) return
        close()
        val buffer = ReplayBuffer(mode.seconds)
        recording = buffer
        refresh()
        sampling = scope.launch {
            while (recording === buffer) {
                val activity = resumed.lastOrNull()
                if (activity != null && button?.isShown == true) runCatching {
                    buffer.sample(activity, System.currentTimeMillis())
                }
                delay(500)
            }
        }
    }

    /** A report whose activity is being recreated, and that activity's class. */
    private var kept: Pair<Class<out Activity>, Draft>? = null

    fun start(visible: List<Activity> = emptyList()) {
        app.registerActivityLifecycleCallbacks(this)
        resumed.addAll(visible)
        started.addAll(visible)
        foreground = visible.isNotEmpty()
        configure()
        refresh()
        io.launch {
            Voice.sweep(app.cacheDir)
            queue.retry()
        }
    }

    /** Returns the resumed activities, for a client that takes over. */
    fun stop(): List<Activity> {
        app.unregisterActivityLifecycleCallbacks(this)
        interactions.values.forEach { it.detach() }
        interactions.clear()
        runCatching { connectivity?.unregisterNetworkCallback(changes) }
        prompt?.dismiss()
        prompt = null
        journal.stop()
        started.clear()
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
        onActivityStarted(activity)
        observe(activity)
        activity.window.decorView.post { if (activity in resumed) ask() }
        val (host, draft) = kept ?: return refresh()
        kept = null
        if (host == activity.javaClass && !activity.isFinishing) show(activity, draft)
        refresh()
    }
    override fun onActivityPaused(activity: Activity) {
        resumed.remove(activity)
        interactions.remove(activity)?.detach()
        cancelOpening()
        refresh()
    }
    // Paused is not enough: a permission dialog pauses an app still on screen.
    override fun onActivityStopped(activity: Activity) {
        started.remove(activity)
        if (started.isEmpty()) background = scope.launch {
            delay(500)
            foreground = false
            trail?.add("app", "state" to "background")
            recording = null
            sampling?.cancel()
            if (diagnostics) context?.let { journal.rest(it) }
        }
        flow?.takeIf { it.host === activity }?.cancelRecording()
    }
    override fun onActivityDestroyed(activity: Activity) {
        prompt?.takeIf { it.ownerActivity === activity }?.let {
            // Unanswered, as when a splash screen finishes. Ask on the next one.
            it.dismiss()
            prompt = null
            prompted = false
            ask()
        }
        val open = flow?.takeIf { it.host === activity } ?: return
        close()
        // Rotation, dark mode, font size: the person is still in the form.
        if (activity.isChangingConfigurations) kept = activity.javaClass to open.draft
    }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) {
        started.add(activity)
        background?.cancel()
        if (foreground) return
        foreground = true
        trail?.add("app", "state" to "foreground")
        if (enabled && diagnostics) context?.let { journal.watch(it) }
    }
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit

    private fun refresh() {
        button?.let { (it.parent as? ViewGroup)?.removeView(it) }
        button = null
        sensors?.unregisterListener(shake)
        val activity = resumed.lastOrNull() ?: return
        if (!enabled || flow != null || opening != null) return
        when (if (recording != null) Trigger.BUTTON else options.trigger) {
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
                    id = R.id.tellfix_control
                    feedbackStyle(primary = true)
                    setText(R.string.tellfix_feedback)
                    contentDescription = "Report feedback"
                    if (recording != null) {
                        text = "● Stop replay"
                        contentDescription = "Stop replay"
                    }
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

    fun open(kind: Kind? = null, screenshot: Bitmap? = null, crashOnly: Boolean = false) {
        val activity = resumed.lastOrNull() ?: return
        if (flow != null || opening != null || activity.isFinishing) return
        val now = System.currentTimeMillis()
        val frames = recording?.let { if (activity.protectedScreen()) emptyList() else it.finish(now) }
        recording = null
        sampling?.cancel()
        opening = scope.launch {
            val job = coroutineContext.job
            try {
                refresh()
                if (diagnostics && enabled) journal.awaitRestore()
                val snapshot = context?.snapshot(now, options.trail)
                val crash = snapshot?.second
                val skipCapture = frames != null || crashOnly
                val root = activity.window.decorView
                if (!root.afterDraw() || root.width == 0 || root.height == 0) return@launch
                val image = if (skipCapture || kind == Kind.FEATURE || activity.protectedScreen()) null else try {
                    activity.capture { screenshot ?: provider?.invoke() }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                ensureActive()
                if (activity !== resumed.lastOrNull() || activity.isFinishing || activity.isDestroyed) return@launch
                val info = activity.metadata(title, url, options.sdk).copy(identity = identity, consoleErrors = logs.snapshot())
                val video = if (!frames.isNullOrEmpty()) try {
                    withContext(Dispatchers.Default) { encodeReplay(frames, activity.cacheDir) }
                } catch (e: CancellationException) { throw e } catch (_: Exception) { null } else null
                ensureActive()
                // Without a picture the chooser has no way to report the crash.
                val crashed = kind == null && frames == null && image == null && crash != null
                show(activity, Draft(info, fields, image, if (video != null || crashed) Kind.BUG else kind,
                    snapshot?.first, crash, video, frames != null && video == null))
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
        var clean = if (hook == null) report else hook(report) ?: return Delivery.Dropped
        // A filter that redacts a log or screen must not leave a duplicate in the trail.
        if (clean.events === report.events && (clean.metadata.consoleErrors != report.metadata.consoleErrors ||
            clean.metadata.title != report.metadata.title)) clean = clean.copy(events = null)
        if (!enabled && (clean.crash != null || clean.events != null || clean.video != null)) return Delivery.Dropped
        // The form keeps its copy for another try. Later reports must not repeat
        // it, or one the hook took out, even if the app closes while uploading.
        if (report.crash != null) discardCrash()
        return withContext(Dispatchers.IO) { queue.submit(clean) }
    }
}
