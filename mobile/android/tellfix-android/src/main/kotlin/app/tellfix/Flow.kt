package app.tellfix

import android.app.Activity
import android.app.Dialog
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.graphics.Typeface
import android.os.Build
import android.text.Editable
import android.text.TextWatcher
import android.view.*
import android.widget.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun WindowInsets.safe(): Rect =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val inset = getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
        Rect(inset.left, inset.top, inset.right, inset.bottom)
    } else {
        @Suppress("DEPRECATION")
        Rect(systemWindowInsetLeft, systemWindowInsetTop, systemWindowInsetRight, systemWindowInsetBottom)
    }

internal enum class Step { CHOOSER, MARKUP, COMPOSE }

/** What the person has done so far. It outlives the dialog, which an activity takes down when it is recreated. */
internal class Draft(val info: Metadata, private val fields: List<ReportField>, val image: Bitmap?, initial: Kind? = null,
    val events: ByteArray? = null, val crash: ByteArray? = null, val video: ByteArray? = null, val replayFailed: Boolean = false) {
    var step = when (initial) {
        null -> Step.CHOOSER
        Kind.BUG -> if (image == null && (crash != null || video != null)) Step.COMPOSE else Step.MARKUP
        Kind.FEATURE -> Step.COMPOSE
    }
    var kind = initial ?: Kind.BUG
    var message = ""
    var importance = Importance.NICE
    var audio: ByteArray? = null
    var tool = Tool.BOX
    var label = ""
    val marks = mutableListOf<Mark>()
    var sending = false
    var problem: String? = null
    var delivery: Delivery? = null

    suspend fun report(): Report {
        val report = Report(kind, message, info, fields, importance.takeIf { kind == Kind.FEATURE }, audio = audio,
            events = events, crash = crash, video = video)
        if (kind != Kind.BUG || image == null) return report
        val drawn = marks.toList()
        val (png, ratio) = withContext(Dispatchers.Default) { image.bake(drawn, info.viewport) }
        return report.copy(metadata = info.copy(devicePixelRatio = ratio),
            region = drawn.region(info.viewport), screenshot = png)
    }
}

internal class Flow(val host: Activity, private val client: Client, val draft: Draft) : Dialog(host, if (host.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
        Configuration.UI_MODE_NIGHT_YES) android.R.style.Theme_Material_NoActionBar
    else android.R.style.Theme_Material_Light_NoActionBar) {
    private val content = column()
    private val editor = draft.image?.let { Editor(context, it, draft) }
    private val error = text("").apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
    private val record = button("") { voice.tap() }
    private val submit = button("", primary = true) { if (it.isEnabled) send() }
    private val edit = button("Edit screenshot") { markup() }
    private val voice: Voice = Voice(host, draft) {
        draft.problem = it
        update()
    }

    private fun dp(units: Int) = (units * context.resources.displayMetrics.density).toInt()
    private fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private fun text(label: String) = TextView(context).apply {
        text = label
        textSize = 16f
        setPadding(0, dp(12), 0, dp(8))
    }

    private fun button(label: String, primary: Boolean = false, action: (View) -> Unit) = Button(context).apply {
        text = label
        feedbackStyle(primary)
        setOnClickListener(action)
    }

    private fun input(prompt: String, initial: String, change: (String) -> Unit) = EditText(context).apply {
        hint = prompt
        setText(initial)
        textSize = 16f
        addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable) = change(s.toString())
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        })
    }

    fun open() {
        val root = column()
        root.setBackgroundColor(if (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
            Configuration.UI_MODE_NIGHT_YES) android.graphics.Color.BLACK else android.graphics.Color.WHITE)
        val header = LinearLayout(context)
        header.addView(text("Send feedback").apply {
            setTypeface(Typeface.DEFAULT, Typeface.BOLD)
            if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        }, LinearLayout.LayoutParams(0, -2, 1f))
        header.addView(button("Close") { dismiss() })
        root.addView(header)
        root.addView(ScrollView(context).apply { addView(content) })
        root.setOnApplyWindowInsetsListener { view, insets ->
            val box = insets.safe()
            // The view has no width yet when the first insets arrive.
            val margin = dp(maxOf(16, (context.resources.configuration.screenWidthDp - 680) / 2))
            view.setPadding(margin + box.left, dp(12) + box.top, margin + box.right, dp(12) + box.bottom)
            insets
        }
        window?.apply {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                @Suppress("DEPRECATION")
                setDecorFitsSystemWindows(false)
            } else {
                @Suppress("DEPRECATION")
                setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            }
        }
        setContentView(root)
        when {
            draft.delivery != null -> sent()
            draft.step == Step.CHOOSER -> chooser()
            draft.step == Step.MARKUP -> markup()
            else -> compose(draft.kind)
        }
        show()
        window?.setLayout(-1, -1)
    }

    private fun chooser() {
        draft.step = Step.CHOOSER
        content.removeAllViews()
        if (draft.replayFailed) content.addView(text("Replay unavailable. No recording was attached."))
        val replay = client.options.replay
        if (client.enabled && replay is Replay.Rolling && !host.protectedScreen()) {
            content.addView(button("Start masked replay") { client.record() })
            content.addView(text("Keep the last ${replay.seconds.coerceIn(30, 60)} seconds on this device. Tap Stop replay to review the report. No microphone."))
        }
        if (editor != null) {
            content.addView(button("Screenshot") { markup() })
            content.addView(text("Mark up the screen, then talk it through"))
        } else {
            content.addView(text("This screen can’t be captured. Open a screen that allows screenshots to report a bug."))
        }
        content.addView(button("Suggest a feature") { compose(Kind.FEATURE) })
        content.addView(text("Tell us what you wish it did"))
    }

    private fun markup() {
        val canvas = editor ?: return chooser()
        draft.step = Step.MARKUP
        content.removeAllViews()
        val tools = LinearLayout(context)
        val label = input("Type a label, then tap to place", draft.label) { draft.label = it }
        label.visibility = if (draft.tool == Tool.TEXT) View.VISIBLE else View.GONE
        for (tool in Tool.entries) {
            tools.addView(button(tool.name.lowercase().replaceFirstChar { it.uppercase() }) {
                draft.tool = tool
                label.visibility = if (tool == Tool.TEXT) View.VISIBLE else View.GONE
                for (i in 0 until Tool.entries.size) tools.getChildAt(i).isSelected = i == tool.ordinal
            }.apply { isSelected = draft.tool == tool })
        }
        tools.addView(button("Undo") { canvas.undo() })
        content.addView(HorizontalScrollView(context).apply { addView(tools) })
        content.addView(label)
        content.addView(canvas, -1, dp(maxOf(180, context.resources.configuration.screenHeightDp - 280)))
        content.addView(button("Continue", primary = true) { compose(Kind.BUG) })
    }

    private fun compose(choice: Kind) {
        draft.step = Step.COMPOSE
        draft.kind = choice
        content.removeAllViews()
        if (draft.events != null) content.addView(text("Includes recent app steps."))
        if (draft.crash != null) content.addView(text("Includes system crash or ANR details."))
        if (draft.video != null) content.addView(text("Masked replay attached. Close to discard."))
        if (choice == Kind.BUG) {
            if (editor != null) content.addView(edit)
        } else {
            content.addView(text("Importance"))
            val group = RadioGroup(context)
            for ((index, name) in listOf("Nice to have", "Important", "Blocking me").withIndex()) {
                val value = Importance.entries[index]
                group.addView(RadioButton(context).apply {
                    id = View.generateViewId()
                    text = name
                    isChecked = value == draft.importance
                    setOnClickListener { draft.importance = value }
                })
            }
            content.addView(group)
        }
        val prompt = if (choice == Kind.BUG) "What went wrong?" else "What would you like to see?"
        content.addView(input(prompt, draft.message) {
            draft.message = it
            draft.problem = null
            update()
        }.apply { minLines = 4 })
        if (client.options.voiceNotes && host.declaresMicrophone()) content.addView(record)
        content.addView(error)
        content.addView(submit)
        update()
    }

    fun cancelRecording() {
        if (voice.busy) {
            voice.cancel()
            draft.problem = "Recording cancelled."
            update()
        }
    }

    override fun onStop() {
        voice.cancel()
        super.onStop()
    }

    private fun update() {
        val sending = draft.sending
        record.text = voice.label
        edit.isEnabled = !voice.busy && !sending
        record.isEnabled = !sending
        submit.isEnabled = !sending && !voice.busy && draft.message.length <= 10000 &&
            (draft.kind == Kind.BUG || draft.message.isNotBlank() || draft.audio != null)
        submit.text = if (sending) "Sending…" else if (draft.kind == Kind.BUG) "Send report" else "Send idea"
        error.text = if (draft.message.length > 10000) "Keep your message under 10,000 characters." else draft.problem
    }

    private fun send() {
        client.send(draft)
        update()
    }

    /** Shows how sending went: the result, or the form again with what went wrong. */
    fun sent() {
        val delivery = draft.delivery ?: return update()
        content.removeAllViews()
        content.addView(text(when (delivery) {
            is Delivery.Sent -> "Thanks for your feedback!"
            Delivery.Queued -> "Saved on this device. We’ll retry when you’re online."
            Delivery.Dropped -> "Report cancelled."
        }))
        content.addView(button("Done", primary = true) { dismiss() })
    }
}
