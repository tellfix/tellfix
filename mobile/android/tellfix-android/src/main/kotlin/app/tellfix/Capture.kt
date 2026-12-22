package app.tellfix

import android.app.Activity
import android.content.ContextWrapper
import android.graphics.*
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.InputType.*
import android.text.method.PasswordTransformationMethod
import android.view.*
import android.view.inspector.WindowInspector
import android.widget.TextView
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlin.math.roundToInt

var View.tellfixMasked: Boolean
    get() = getTag(R.id.tellfix_masked) == true
    set(value) = setTag(R.id.tellfix_masked, value)

/** For rendered subtrees such as Compose. Rectangles are in window pixels. */
@Suppress("UNCHECKED_CAST")
fun View.tellfixMaskBounds(token: Any, bounds: RectF?) {
    val masks = getTag(R.id.tellfix_masks) as? MutableMap<Any, RectF>
        ?: mutableMapOf<Any, RectF>().also { setTag(R.id.tellfix_masks, it) }
    if (bounds == null) masks.remove(token) else masks[token] = bounds
}

private fun View.password(): Boolean {
    if (this !is TextView) return false
    if (transformationMethod is PasswordTransformationMethod) return true
    val variation = inputType and TYPE_MASK_VARIATION
    return when (inputType and TYPE_MASK_CLASS) {
        TYPE_CLASS_TEXT -> variation == TYPE_TEXT_VARIATION_PASSWORD ||
            variation == TYPE_TEXT_VARIATION_VISIBLE_PASSWORD || variation == TYPE_TEXT_VARIATION_WEB_PASSWORD
        TYPE_CLASS_NUMBER -> variation == TYPE_NUMBER_VARIATION_PASSWORD
        else -> false
    }
}

private fun View.walk(visit: (View) -> Unit) {
    if (!isShown) return
    visit(this)
    if (this is ViewGroup) for (i in 0 until childCount) getChildAt(i).walk(visit)
}

private fun View.offsetFrom(base: View): Point {
    val src = IntArray(2).also(::getLocationOnScreen)
    val dst = IntArray(2).also(base::getLocationOnScreen)
    return Point(src[0] - dst[0], src[1] - dst[1])
}

internal fun View.masks(): List<RectF> = buildList {
    val origin = IntArray(2).also(::getLocationInWindow)
    walk { view ->
        if (view.tellfixMasked || view.password()) {
            val visible = Rect()
            if (view.getGlobalVisibleRect(visible)) add(RectF(visible))
        }
        (view.getTag(R.id.tellfix_masks) as? Map<*, *>)?.values?.forEach {
            add(RectF(it as RectF).apply { offset(-origin[0].toFloat(), -origin[1].toFloat()) })
        }
    }
}

private fun View.protectedWindow() =
    ((layoutParams as? WindowManager.LayoutParams)?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE != 0

internal fun Activity.protectedScreen(): Boolean =
    window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0 || roots().any { it.protectedWindow() }

private fun Activity.roots(): List<View> {
    val root = window.decorView
    if (Build.VERSION.SDK_INT < 29) return listOf(root)
    // A top-level dialog can have its own window token. Its activity
    // token or themed context still identifies the owner. Never include
    // another activity just because it belongs to the same process.
    val token = (root.layoutParams as? WindowManager.LayoutParams)?.token
    return listOf(root) + WindowInspector.getGlobalWindowViews().filter { view ->
        if (view === root || !view.isShown) return@filter false
        val params = view.layoutParams as? WindowManager.LayoutParams
        var owner = view.context
        while (owner is ContextWrapper && owner !is Activity) owner = owner.baseContext
        owner === this || (token != null && params?.token == token) ||
            view.applicationWindowToken == root.applicationWindowToken
    }
}

internal suspend fun View.afterDraw() = withTimeoutOrNull(1500) {
    suspendCancellableCoroutine { continuation ->
        val observer = viewTreeObserver
        val listener = object : ViewTreeObserver.OnDrawListener {
            override fun onDraw() {
                post {
                    if (observer.isAlive) observer.removeOnDrawListener(this)
                    if (continuation.isActive) continuation.resume(true)
                }
            }
        }
        observer.addOnDrawListener(listener)
        continuation.invokeOnCancellation { post { if (observer.isAlive) observer.removeOnDrawListener(listener) } }
        invalidate()
    }
} == true

private suspend fun copyPixels(request: (PixelCopy.OnPixelCopyFinishedListener, Handler) -> Unit) =
    suspendCancellableCoroutine { continuation ->
        try {
            request(PixelCopy.OnPixelCopyFinishedListener { continuation.resume(it == PixelCopy.SUCCESS) },
                Handler(Looper.getMainLooper()))
        } catch (_: IllegalArgumentException) {
            continuation.resume(false)
        }
    }

private fun bitmap(width: Int, height: Int, scale: Float) = Bitmap.createBitmap(
    (width * scale).roundToInt().coerceAtLeast(1), (height * scale).roundToInt().coerceAtLeast(1),
    Bitmap.Config.ARGB_8888,
)

private fun Canvas.fit(image: Bitmap, width: Int, height: Int, paint: Paint? = null) {
    drawBitmap(image, null, Rect(0, 0, width, height), paint)
}

// SurfaceView owns a separate buffer. Fill the window's transparent holes
// behind its controls instead of painting video over the controls.
private suspend fun Canvas.surfaces(root: View, scale: Float) {
    val surfaces = mutableListOf<SurfaceView>()
    root.walk { if (it is SurfaceView && it.holder.surface.isValid) surfaces.add(it) }
    val behind = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_OVER) }
    for (view in surfaces) {
        val visible = Rect()
        if (!view.getGlobalVisibleRect(visible)) continue
        val frame = bitmap(view.width, view.height, scale)
        if (copyPixels { done, handler -> PixelCopy.request(view, frame, done, handler) }) {
            val offset = view.offsetFrom(root)
            save()
            clipRect(visible)
            translate(offset.x.toFloat(), offset.y.toFloat())
            fit(frame, view.width, view.height, behind)
            restore()
        }
    }
}

/** [supply] is asked for a host's own image. Null means draw the windows. */
internal suspend fun Activity.capture(supply: suspend () -> Bitmap? = { null }): Bitmap? {
    if (protectedScreen()) return null
    val root = window.decorView
    val scale = minOf(1f, 2f / resources.displayMetrics.density)
    val image = bitmap(root.width, root.height, scale)
    val canvas = Canvas(image).apply { scale(scale, scale) }
    val windows = roots()
    // Before and after the pixels are taken, so a view that moves meanwhile is covered in both places.
    val masks = windows.associateWith { it.masks() }
    val supplied = supply()
    if (supplied != null) {
        val source = if (Build.VERSION.SDK_INT >= 26 && supplied.config == Bitmap.Config.HARDWARE)
            supplied.copy(Bitmap.Config.ARGB_8888, false) else supplied
        canvas.fit(source, root.width, root.height)
    } else {
        val copied = Build.VERSION.SDK_INT >= 26 && copyPixels { done, handler ->
            PixelCopy.request(window, image, done, handler)
        }
        if (!copied) root.draw(canvas)
        canvas.surfaces(root, scale)
        for (overlay in windows.drop(1)) {
            val offset = overlay.offsetFrom(root)
            val saved = canvas.save()
            canvas.translate(offset.x.toFloat(), offset.y.toFloat())
            // A hardware bitmap, which image loaders use by default, cannot be
            // drawn in software. Cover that window and keep the rest.
            val drawn = runCatching { overlay.draw(canvas) }.isSuccess
            canvas.restoreToCount(saved)
            if (!drawn) canvas.drawRect(offset.x.toFloat(), offset.y.toFloat(),
                (offset.x + overlay.width).toFloat(), (offset.y + overlay.height).toFloat(),
                Paint().apply { color = Color.BLACK })
        }
    }
    if (protectedScreen() || roots() != windows) return null
    val mask = Paint().apply { color = Color.BLACK }
    for (view in windows) {
        val offset = view.offsetFrom(root)
        canvas.save()
        canvas.translate(offset.x.toFloat(), offset.y.toFloat())
        for (rect in masks.getValue(view) + view.masks()) {
            rect.inset(-1f / scale, -1f / scale)
            canvas.drawRect(rect, mask)
        }
        canvas.restore()
    }
    return image
}
