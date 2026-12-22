package app.tellfix

import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.StateListDrawable
import android.widget.Button

/** Match the widget's neutral surfaces, inverse primary action and visible keyboard focus. */
internal fun Button.feedbackStyle(primary: Boolean = false) {
    val dark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val brand = if (dark) Color.WHITE else Color.BLACK
    val inverse = if (dark) Color.BLACK else Color.WHITE
    val subtle = if (dark) Color.rgb(40, 40, 40) else Color.rgb(240, 240, 240)
    val focus = Color.rgb(128, 128, 128)
    val density = resources.displayMetrics.density
    val gap = (4 * density).toInt()
    fun surface(color: Int, outline: Boolean) = InsetDrawable(GradientDrawable().apply {
        setColor(color)
        cornerRadius = 12 * density
        if (outline) setStroke((2 * density).toInt(), focus)
    }, gap)
    val states = arrayOf(
        intArrayOf(-android.R.attr.state_enabled), intArrayOf(android.R.attr.state_pressed),
        intArrayOf(android.R.attr.state_focused), intArrayOf(android.R.attr.state_selected), intArrayOf(),
    )
    val normal = if (primary) brand else subtle
    val label = if (primary) inverse else brand
    backgroundTintList = null
    background = StateListDrawable().apply {
        addState(states[0], surface(subtle, false))
        addState(states[1], surface(brand, true))
        addState(states[2], surface(normal, true))
        addState(states[3], surface(brand, false))
        addState(states[4], surface(normal, false))
    }
    setTextColor(ColorStateList(states, intArrayOf(focus, inverse, label, inverse, label)))
    setTypeface(Typeface.DEFAULT, Typeface.BOLD)
    isAllCaps = false
    stateListAnimator = null
    elevation = 0f
    textSize = 16f
    minHeight = (56 * density).toInt()
    minWidth = (64 * density).toInt()
    minimumWidth = minWidth
    setPadding(4 * gap, 3 * gap, 4 * gap, 3 * gap)
}
