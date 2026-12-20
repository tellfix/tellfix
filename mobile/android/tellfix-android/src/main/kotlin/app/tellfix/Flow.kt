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
import kotlinx.coroutines.*

@Suppress("DEPRECATION")
internal fun WindowInsets.safe(): Rect {
    if (Build.VERSION.SDK_INT >= 30) {
        val inset = getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
        return Rect(inset.left, inset.top, inset.right, inset.bottom)
    }
    return Rect(systemWindowInsetLeft, systemWindowInsetTop, systemWindowInsetRight, systemWindowInsetBottom)
}

internal class Flow(
    val host: Activity,
    private val client: Client,
    private val info: Metadata,
    private val fields: List<ReportField>,
    image: Bitmap?,
) : Dialog(host, if (host.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
        Configuration.UI_MODE_NIGHT_YES) android.R.style.Theme_Material_NoActionBar
    else android.R.style.Theme_Material_Light_NoActionBar) {
    private val scope = MainScope()
    private val content = column()
    private val editor = image?.let { Editor(context, it, info.viewport) }
    private var message = ""
    private var importance = Importance.NICE
    private var kind = Kind.BUG
    private var sending = false
    private val error = text("").apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
    private val record = button("") { voice.tap() }
    private val submit = button("", primary = true) { send() }
    private val edit = button("Edit screenshot") { markup() }
    private val voice: Voice = Voice(host) { update(it) }

    private fun dp(units: Int) = (units * context.resources.displayMetrics.density).toInt()
    private fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private fun text(label: String) = TextView(context).apply {
        text = label
        textSize = 16f
        setPadding(0, dp(12), 0, dp(8))
    }

    private fun button(label: String, primary: Boolean = false, action: () -> Unit) = Button(context).apply {
        text = label
        feedbackStyle(primary)
        setOnClickListener { if (!sending) action() }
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

    @Suppress("DEPRECATION")
    fun show(initial: Kind?) {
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
            val margin = maxOf(dp(16), (view.width - dp(680)) / 2)
            view.setPadding(margin + box.left, dp(12) + box.top, margin + box.right, dp(12) + box.bottom)
            insets
        }
        window?.apply {
            if (Build.VERSION.SDK_INT >= 30) setDecorFitsSystemWindows(false)
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        setContentView(root)
        when (initial) {
            null -> chooser()
            Kind.BUG -> markup()
            Kind.FEATURE -> compose(Kind.FEATURE)
        }
        show()
        window?.setLayout(-1, -1)
    }

    private fun chooser() {
        content.removeAllViews()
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
        content.removeAllViews()
        val tools = LinearLayout(context)
        val label = input("Type a label, then tap to place", canvas.label) { canvas.label = it }
        label.visibility = if (canvas.tool == Tool.TEXT) View.VISIBLE else View.GONE
        for (tool in Tool.entries) {
            tools.addView(button(tool.name.lowercase().replaceFirstChar { it.uppercase() }) {
                canvas.tool = tool
                label.visibility = if (tool == Tool.TEXT) View.VISIBLE else View.GONE
                for (i in 0 until Tool.entries.size) tools.getChildAt(i).isSelected = i == tool.ordinal
            }.apply { isSelected = canvas.tool == tool })
        }
        tools.addView(button("Undo") { canvas.undo() })
        content.addView(HorizontalScrollView(context).apply { addView(tools) })
        content.addView(label)
        content.addView(canvas, -1, dp(maxOf(180, context.resources.configuration.screenHeightDp - 280)))
        content.addView(button("Continue", primary = true) { compose(Kind.BUG) })
    }

    private fun compose(choice: Kind) {
        kind = choice
        content.removeAllViews()
        if (kind == Kind.BUG) content.addView(edit) else {
            content.addView(text("Importance"))
            val group = RadioGroup(context)
            for ((index, name) in listOf("Nice to have", "Important", "Blocking me").withIndex()) {
                val value = Importance.entries[index]
                group.addView(RadioButton(context).apply {
                    id = View.generateViewId()
                    text = name
                    isChecked = value == importance
                    setOnClickListener { importance = value }
                })
            }
            content.addView(group)
        }
        val prompt = if (kind == Kind.BUG) "What went wrong?" else "What would you like to see?"
        content.addView(input(prompt, message) {
            message = it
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
            update("Recording cancelled.")
        }
    }

    override fun onStop() {
        voice.cancel()
        scope.cancel()
        super.onStop()
    }

    private fun update(problem: String? = null) {
        record.text = voice.label
        edit.isEnabled = !voice.busy && !sending
        record.isEnabled = !sending
        submit.isEnabled = !sending && !voice.busy && message.length <= 10000 &&
            (kind == Kind.BUG || message.isNotBlank() || voice.audio != null)
        submit.text = if (sending) "Sending…" else if (kind == Kind.BUG) "Send report" else "Send idea"
        error.text = if (message.length > 10000) "Keep your message under 10,000 characters." else problem
    }

    private fun send() {
        if (!submit.isEnabled) return
        sending = true
        update()
        setCancelable(false)
        val draft = Report(kind, message, info, fields, importance.takeIf { kind == Kind.FEATURE }, audio = voice.audio)
        scope.launch {
            val delivery = try {
                val report = if (kind == Kind.BUG && editor != null) {
                    val marks = editor.marks.toList()
                    val (png, ratio) = withContext(Dispatchers.Default) { editor.bake(marks) }
                    draft.copy(metadata = info.copy(devicePixelRatio = ratio),
                        region = marks.region(info.viewport), screenshot = png)
                } else draft
                client.submit(report)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                sending = false
                update(e.message ?: "Could not send feedback.")
                return@launch
            } finally {
                setCancelable(true)
            }
            sending = false
            content.removeAllViews()
            content.addView(text(when (delivery) {
                is Delivery.Sent -> "Thanks for your feedback!"
                Delivery.Queued -> "Saved on this device. We’ll retry when you’re online."
                Delivery.Dropped -> "Report cancelled."
            }))
            content.addView(button("Done", primary = true) { dismiss() })
            client.result?.invoke(delivery)
        }
    }
}
