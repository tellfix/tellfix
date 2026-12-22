package app.tellfix

import java.awt.image.BufferedImage
import java.io.IOException
import javax.imageio.ImageIO
import javax.imageio.stream.MemoryCacheImageInputStream

// Only raster images. Read dimensions before allocating the pixel buffer and
// subsample large screens to keep even a highly compressed image small.
internal fun screenshot(bytes: ByteArray): BufferedImage? {
    val format = when {
        bytes.take(4) == listOf<Byte>(-119, 80, 78, 71) -> "png"
        bytes.take(3) == listOf<Byte>(-1, -40, -1) -> "jpeg"
        bytes.size >= 12 && bytes.decodeToString(0, 4) == "RIFF" && bytes.decodeToString(8, 12) == "WEBP" -> "webp"
        else -> return null
    }
    val reader = ImageIO.getImageReadersByFormatName(format).asSequence().firstOrNull() ?: return null
    try {
        MemoryCacheImageInputStream(bytes.inputStream()).use {
            reader.input = it
            val width = reader.getWidth(0)
            val height = reader.getHeight(0)
            if (width !in 1..16384 || height !in 1..16384 || width * height > 40_000_000) return null
            val scale = maxOf(1, (width + 999) / 1000, (height + 1999) / 2000)
            return reader.read(0, reader.defaultReadParam.apply { setSourceSubsampling(scale, scale, 0, 0) })
        }
    } catch (_: IOException) {
        return null
    } catch (_: RuntimeException) {
        return null
    } finally {
        reader.dispose()
    }
}
