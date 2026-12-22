package app.tellfix

import android.app.Activity
import android.graphics.Rect
import android.text.Editable
import android.text.TextWatcher
import android.view.*
import android.widget.EditText
import kotlin.math.abs

// Observe the host callback without consuming events. Never copy text, hints or
// content descriptions (often user data). Resource names are developer IDs.
internal class Interactions(
    private val activity: Activity, private val trail: Trail,
    private val original: Window.Callback = activity.window.callback,
) : Window.Callback by original, ViewTreeObserver.OnGlobalFocusChangeListener, TextWatcher {
    private val root = activity.window.decorView
    private var focused: EditText? = null
    private var start: Pair<Float, Float>? = null
    private var active = true
    private val slop = ViewConfiguration.get(activity).scaledTouchSlop
    init {
        activity.window.callback = this
        root.viewTreeObserver.addOnGlobalFocusChangeListener(this)
        onGlobalFocusChanged(null, root.findFocus())
    }

    fun detach() {
        active = false
        focused?.removeTextChangedListener(this)
        root.viewTreeObserver.removeOnGlobalFocusChangeListener(this)
        if (activity.window.callback === this) activity.window.callback = original
    }

    private fun View.identifier(): String? =
        if (id == View.NO_ID) null else runCatching { resources.getResourceEntryName(id) }.getOrNull()

    override fun onGlobalFocusChanged(oldFocus: View?, newFocus: View?) {
        focused?.removeTextChangedListener(this)
        focused = newFocus as? EditText
        focused?.addTextChangedListener(this)
    }
    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
    override fun afterTextChanged(s: Editable?) {
        val field = focused ?: return
        val rect = Rect()
        if (active && !activity.protectedScreen() && field.getGlobalVisibleRect(rect) &&
            root.masks().none { it.intersects(rect.left.toFloat(), rect.top.toFloat(), rect.right.toFloat(), rect.bottom.toFloat()) })
            trail.add("input", "field" to field.identifier())
    }

    private fun View.hit(x: Float, y: Float): View? {
        val rect = Rect()
        if (!isShown || !getGlobalVisibleRect(rect) || !rect.contains(x.toInt(), y.toInt())) return null
        if (this is ViewGroup) for (i in childCount - 1 downTo 0) getChildAt(i).hit(x, y)?.let { return it }
        return this
    }

    // Kotlin's delegation leaves out the methods Java gives a default body.
    @android.annotation.TargetApi(26)
    override fun onPointerCaptureChanged(hasCapture: Boolean) = original.onPointerCaptureChanged(hasCapture)
    override fun onProvideKeyboardShortcuts(data: List<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) =
        original.onProvideKeyboardShortcuts(data, menu, deviceId)

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (active) runCatching { observe(event) }
        return original.dispatchTouchEvent(event)
    }

    private fun observe(event: MotionEvent) {
        val x = event.x
        val y = event.y
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> start = if (activity.protectedScreen() || root.masks().any { it.contains(x, y) })
                null else x to y
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> start = null
            MotionEvent.ACTION_UP -> {
                val (sx, sy) = start ?: return
                start = null
                if (activity.protectedScreen() || root.masks().any { it.contains(x, y) || it.contains(sx, sy) }) return
                val dx = x - sx
                val dy = y - sy
                if (maxOf(abs(dx), abs(dy)) > slop) {
                    val direction = if (abs(dx) > abs(dy)) {
                        if (dx < 0) "right" else "left"
                    } else if (dy < 0) "down" else "up"
                    trail.add("scroll", "direction" to direction)
                } else {
                    val view = root.hit(x, y) ?: return
                    if (view.id == R.id.tellfix_control) return
                    val density = root.resources.displayMetrics.density
                    trail.add("tap", "x" to x / density, "y" to y / density, "id" to view.identifier())
                }
            }
        }
    }
}
