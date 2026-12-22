package app.tellfix

import android.app.Activity
import android.graphics.*
import android.graphics.drawable.ColorDrawable
import android.media.*
import android.view.*
import android.widget.*
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.roundToInt

sealed interface Replay {
    data object Off : Replay
    data class Rolling(val seconds: Int = 30) : Replay
}

internal data class Frame(val time: Long, val png: ByteArray)

internal class ReplayBuffer(seconds: Int) {
    private val span = seconds.coerceIn(30, 60) * 1000L
    private val frames = ArrayDeque<Frame>()
    private var width = 0
    private var height = 0

    fun sample(host: Activity, now: Long) {
        val root = host.window.decorView
        if (host.protectedScreen() || root.width <= 0 || root.height <= 0) {
            frames.clear()
            return
        }
        if (width != root.width || height != root.height) frames.clear()
        width = root.width
        height = root.height
        val scale = 480f / maxOf(width, height)
        val bitmap = Bitmap.createBitmap((width * scale).roundToInt().coerceAtLeast(2) and -2,
            (height * scale).roundToInt().coerceAtLeast(2) and -2, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        canvas.scale(scale, scale)
        val paint = Paint()
        // Render only solid backgrounds. Never draw text, image drawables, custom
        // canvas content, WebViews, Compose or surface pixels, even temporarily.
        fun draw(view: View) {
            if (!view.isShown || view.id == R.id.tellfix_control) return
            val bounds = Rect()
            if (!view.getGlobalVisibleRect(bounds)) return
            if (view.tellfixMasked || view !is ViewGroup || view is android.webkit.WebView ||
                view.getTag(R.id.tellfix_masks) != null) {
                paint.color = if (view.tellfixMasked) Color.BLACK else Color.DKGRAY
                canvas.drawRect(bounds, paint)
                return
            }
            (view.background as? ColorDrawable)?.let {
                paint.color = it.color
                canvas.drawRect(bounds, paint)
            }
            for (i in 0 until view.childCount) draw(view.getChildAt(i))
        }
        draw(root)
        paint.color = Color.BLACK
        root.masks().forEach { canvas.drawRect(it, paint) }
        val png = ByteArrayOutputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
            it.toByteArray()
        }
        bitmap.recycle()
        add(Frame(now, png))
    }

    fun add(frame: Frame) {
        if (frames.lastOrNull()?.png?.contentEquals(frame.png) != true) frames.addLast(frame)
        while (frames.size > 1 && (frames[1].time <= frame.time - span ||
            frames.size > 121 || frames.sumOf { it.png.size } > 8 * 1024 * 1024)) frames.removeFirst()
    }

    fun finish(now: Long): List<Frame> {
        if (frames.isEmpty()) return emptyList()
        val start = maxOf(now - span, frames.first().time)
        // The clip opens on the frame that was showing when the window began.
        val result = frames.drop(maxOf(0, frames.indexOfLast { it.time <= start }))
            .map { it.copy(time = maxOf(0, it.time - start)) }.toMutableList()
        val duration = maxOf(now - start, 100)
        if (result.last().time < duration) result.add(result.last().copy(time = duration))
        return result
    }
}

// Use the codec's own row and pixel strides. A neutral chroma plane keeps
// the masked recording grayscale on both planar and interleaved encoders.
internal fun Image.fill(bitmap: Bitmap) {
    val pixels = IntArray(width * height)
    bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
    for ((index, plane) in planes.withIndex()) {
        val step = if (index == 0) 1 else 2
        val buffer = plane.buffer
        for (y in 0 until height / step) for (x in 0 until width / step) {
            val level = if (index == 0) {
                val pixel = pixels[y * width + x]
                16 + ((66 * Color.red(pixel) + 129 * Color.green(pixel) + 25 * Color.blue(pixel) + 128) shr 8)
            } else 128
            buffer.put(y * plane.rowStride + x * plane.pixelStride, level.toByte())
        }
    }
}

internal fun encodeReplay(frames: List<Frame>, directory: File): ByteArray {
    val file = File.createTempFile("tellfix", ".mp4", directory)
    try {
        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        try {
            val muxer = MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            try {
                val first = frames.first().png
                val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(first, 0, first.size, size)
                val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, size.outWidth, size.outHeight)
                format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
                format.setInteger(MediaFormat.KEY_BIT_RATE, 400000)
                format.setInteger(MediaFormat.KEY_FRAME_RATE, 2)
                format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                codec.start()
                val info = MediaCodec.BufferInfo()
                var track = -1
                var next = 0
                var waits = 0
                while (true) {
                    check(waits++ < 500) { "Replay encoder stalled" }
                    val slot = if (next <= frames.size) codec.dequeueInputBuffer(10000) else -1
                    if (slot >= 0) {
                        val frame = frames.getOrNull(next++)
                        if (frame == null) {
                            codec.queueInputBuffer(slot, 0, 0, frames.last().time * 1000, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        } else {
                            val bmp = BitmapFactory.decodeByteArray(frame.png, 0, frame.png.size)
                            checkNotNull(codec.getInputImage(slot)).fill(bmp)
                            codec.queueInputBuffer(slot, 0, bmp.width * bmp.height * 3 / 2, frame.time * 1000, 0)
                            bmp.recycle()
                        }
                    }
                    val out = codec.dequeueOutputBuffer(info, 10000)
                    if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        track = muxer.addTrack(codec.outputFormat)
                        muxer.start()
                    } else if (out >= 0) {
                        waits = 0
                        if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0)
                            muxer.writeSampleData(track, checkNotNull(codec.getOutputBuffer(out)), info)
                        codec.releaseOutputBuffer(out, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
                    }
                }
                // Without an explicit end timestamp MediaMuxer holds the final
                // sample for the previous frame interval, doubling a static clip.
                info.set(0, 0, frames.last().time * 1000 + 1000, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                muxer.writeSampleData(track, java.nio.ByteBuffer.allocateDirect(1), info)
                muxer.stop()
            } finally { muxer.release() }
        } finally { codec.release() }
        return file.readBytes()
    } finally { file.delete() }
}
