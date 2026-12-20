package app.tellfix

import android.content.Context
import android.graphics.*
import android.view.MotionEvent
import android.view.View
import java.io.ByteArrayOutputStream
import kotlin.math.*

internal enum class Tool { BOX, ARROW, PEN, TEXT }

private fun ink() = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(224, 26, 41)
    strokeWidth = 3f
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
    typeface = Typeface.DEFAULT_BOLD
    textSize = 18f
}

// Preview and PNG share the same dp geometry, including the arrowhead and label.
internal data class Mark(val tool: Tool, val points: List<PointF>, val text: String = "") {
    fun draw(canvas: Canvas?): RectF {
        val paint = ink()
        val start = points.first()
        val end = points.last()
        val rect = RectF(start.x, start.y, end.x, end.y).apply { sort() }
        when (tool) {
            Tool.TEXT -> {
                rect.set(start.x, start.y, start.x + paint.measureText(text) + 10, start.y + 28)
                canvas?.drawRect(rect, paint)
                paint.color = Color.WHITE
                canvas?.drawText(text, start.x + 5, start.y + 20, paint)
            }
            Tool.BOX -> {
                paint.style = Paint.Style.STROKE
                canvas?.drawRect(rect, paint)
            }
            Tool.PEN -> {
                var previous = start
                for (point in points) {
                    rect.union(point.x, point.y)
                    canvas?.drawLine(previous.x, previous.y, point.x, point.y, paint)
                    previous = point
                }
            }
            Tool.ARROW -> {
                canvas?.drawLine(start.x, start.y, end.x, end.y, paint)
                val angle = atan2(end.y - start.y, end.x - start.x)
                for (offset in listOf(-.5f, .5f)) {
                    val x = end.x - 14 * cos(angle + offset)
                    val y = end.y - 14 * sin(angle + offset)
                    rect.union(x, y)
                    canvas?.drawLine(end.x, end.y, x, y, paint)
                }
            }
        }
        return rect
    }
}

internal fun List<Mark>.region(size: Viewport): Region? {
    if (isEmpty()) return null
    val boxes = map { it.draw(null) }
    val left = boxes.minOf { it.left }.coerceIn(0f, size.width - 1)
    val top = boxes.minOf { it.top }.coerceIn(0f, size.height - 1)
    return Region(left, top,
        max(1f, boxes.maxOf { it.right }.coerceAtMost(size.width) - left),
        max(1f, boxes.maxOf { it.bottom }.coerceAtMost(size.height) - top))
}

internal fun Bitmap.bake(marks: List<Mark>, size: Viewport): Pair<ByteArray, Float> {
    var pixels = width
    while (pixels > 0) {
        val scale = pixels / size.width
        val output = Bitmap.createBitmap(pixels, (size.height * scale).roundToInt().coerceAtLeast(1),
            Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        canvas.drawBitmap(this, null, Rect(0, 0, output.width, output.height), Paint(Paint.FILTER_BITMAP_FLAG))
        canvas.scale(scale, scale)
        marks.forEach { it.draw(canvas) }
        val png = ByteArrayOutputStream()
        check(output.compress(Bitmap.CompressFormat.PNG, 100, png))
        output.recycle()
        if (png.size() <= PNG_LIMIT) return png.toByteArray() to scale
        pixels = (pixels * .75).toInt()
    }
    error("The screenshot is too large.")
}

// Constructed only from an in-memory capture, never from XML.
@android.annotation.SuppressLint("ViewConstructor")
internal class Editor(context: Context, private val image: Bitmap, private val size: Viewport) : View(context) {
    var tool = Tool.BOX
    var label = ""
    val marks = mutableListOf<Mark>()
    private val bounds = RectF(0f, 0f, size.width, size.height)
    private var pending: Mark? = null
    private val scale get() = min(width / size.width, height / size.height)
    private val leftEdge get() = (width - scale * size.width) / 2
    private val topEdge get() = (height - scale * size.height) / 2

    init {
        isFocusable = true
        update()
    }

    fun bake(snapshot: List<Mark>) = image.bake(snapshot, size)

    fun undo() {
        marks.removeLastOrNull()
        update()
    }

    private fun update() {
        contentDescription = "Screenshot, ${marks.size} marks. Draw to add a mark, or continue without marking."
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        canvas.save()
        canvas.translate(leftEdge, topEdge)
        canvas.scale(scale, scale)
        canvas.clipRect(bounds)
        canvas.drawBitmap(image, null, bounds, null)
        marks.forEach { it.draw(canvas) }
        pending?.draw(canvas)
        canvas.restore()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val point = PointF(((event.x - leftEdge) / scale).coerceIn(0f, size.width),
            ((event.y - topEdge) / scale).coerceIn(0f, size.height))
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                parent.requestDisallowInterceptTouchEvent(true)
                pending = Mark(tool, listOf(point), label.trim())
            }
            MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP -> {
                val current = pending ?: return false
                pending = current.copy(points = if (tool == Tool.PEN) current.points + point
                    else listOf(current.points.first(), point))
                if (event.actionMasked == MotionEvent.ACTION_UP) {
                    if (tool != Tool.TEXT || current.text.isNotBlank()) marks.add(checkNotNull(pending))
                    pending = null
                    update()
                    performClick()
                }
            }
            MotionEvent.ACTION_CANCEL -> pending = null
        }
        invalidate()
        return true
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }
}
