package app.tellfix

import android.graphics.*
import com.google.gson.JsonParser
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ContractTest {
    @get:Rule val temp = TemporaryFolder()
    private val selector = "CheckoutView > PayButton"
    private val size = Viewport(393f, 852f)
    private val info = Metadata(
        "acme://checkout/payment", "CheckoutViewController", size, 2f,
        "Tellfix-Android/0.1.0 (Pixel; Android 14; API 34) com.acme.app/2.3.0 (45)",
        "en-GB", "Europe/London", App("com.acme.app", "Acme", "2.3.0", "45"),
        Device("Pixel", "Google", "14", "portrait", "wifi"), Sdk(),
        Identity("u_1042", "ana@example.com", "Ana Lima"),
        listOf("PaymentService: card token request failed (HTTP 502)", "CheckoutViewController: pay tapped while busy"),
        selector,
    )
    private val report = Report(
        Kind.BUG, "The Pay button does nothing after I change the card", info,
        listOf(ReportField("Plan", "Pro", highlight = true)),
        region = Region(24f, 640f, 342f, 56f, selector), screenshot = byteArrayOf(1, 2), audio = byteArrayOf(3, 4),
    )

    @Test fun fixtureAndMultipart() {
        val expected = JSONObject(checkNotNull(javaClass.getResource("/mobile-report.json")).readText())
        val metadata = expected.getJSONObject("metadata")
        metadata.put("platform", "android").put("userAgent", info.userAgent)
        metadata.getJSONObject("sdk").put("name", "tellfix-android")
        metadata.getJSONObject("device").put("manufacturer", "Google").put("model", "Pixel")
            .put("osName", "Android").put("osVersion", "14")
        val key = expected.getString("projectKey")
        val actual = report.encode(key)
        // Normalize object key order through the JVM's JSON parser.
        assertEquals(JsonParser.parseString(expected.toString()), JsonParser.parseString(actual))
        val bytes = ByteArrayOutputStream()
        report.writeMultipart(bytes, key, "stable")
        val wire = bytes.toString("UTF-8")
        assertTrue(wire.startsWith("--Tellfix-stable\r\nContent-Disposition: form-data; name=\"json\"\r\n\r\n$actual"))
        assertTrue(wire.contains("name=\"screenshot\"; filename=\"screenshot.png\"\r\nContent-Type: image/png\r\n\r\n\u0001\u0002"))
        assertTrue(wire.endsWith("Content-Type: audio/mp4\r\n\r\n\u0003\u0004\r\n--Tellfix-stable--\r\n"))
    }

    @Test fun crashWithoutScreenshotAndPartCaps() {
        val draft = report.copy(screenshot = null, text = "", audio = null, crash = "{}".toByteArray())
        val bytes = ByteArrayOutputStream()
        draft.writeMultipart(bytes, "pk", "id")
        assertTrue(bytes.toString("UTF-8").contains("crash.json"))
        val huge = ByteArray(1024 * 1024 + 1)
        assertThrows(IllegalArgumentException::class.java) { draft.copy(events = huge).encode("pk") }
        assertThrows(IllegalArgumentException::class.java) { draft.copy(crash = huge).encode("pk") }
        assertThrows(IllegalArgumentException::class.java) { draft.copy(kind = Kind.FEATURE).encode("pk") }
    }

    @Test fun featureAndLimits() {
        val feature = Report(Kind.FEATURE, "Idea", info, List(31) { ReportField(" Foo ", "x".repeat(499) + "🙂") },
            Importance.CRITICAL)
        val json = JSONObject(feature.encode("pk"))
        assertEquals("critical", json.getString("importance"))
        val fields = json.getJSONObject("metadata").getJSONArray("fields")
        assertEquals(30, fields.length())
        assertEquals("Foo", fields.getJSONObject(0).getString("label"))
        assertEquals(499, fields.getJSONObject(0).getString("value").length)
        assertThrows(IllegalArgumentException::class.java) { feature.copy(text = " ").encode("pk") }
        assertThrows(IllegalArgumentException::class.java) { report.copy(screenshot = null).encode("pk") }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun retryBacksOffWhileRunning() = runTest {
        val attempts = mutableListOf<Long>()
        val queue = Outbox(temp.root, "pk", "local", this) { _, _ ->
            attempts.add(testScheduler.currentTime)
            if (attempts.size < 4) throw IOException("Offline")
            "id"
        }
        assertEquals(Delivery.Queued, queue.submit(report))
        advanceUntilIdle()
        assertEquals(listOf(0L, 10000L, 30000L, 70000L), attempts)
        assertFalse(temp.root.walk().any { it.isFile })
    }

    @Test fun retryOnlyOriginalRequestUntilExpiry() {
        val scope = CoroutineScope(Dispatchers.IO + Job())
        val attempts = mutableListOf<Pair<String, String>>()
        var offline = true
        fun queue(key: String = "pk", endpoint: String = "local") =
            Outbox(temp.root, key, endpoint, scope) { _, file ->
                attempts.add(file.name to file.readText())
                if (offline) throw IOException()
                "sent"
            }
        try {
            assertEquals(Delivery.Queued, queue().submit(report))
            queue("other").retry()
            queue(endpoint = "other").retry()
            assertEquals(1, attempts.size)
            offline = false
            queue().retry(System.currentTimeMillis() + WEEK - 60000)
            queue().retry()
            assertEquals(listOf(attempts.first(), attempts.first()), attempts)
            offline = true
            queue().submit(report)
            queue().retry(System.currentTimeMillis() + WEEK + 1000)
            assertEquals(3, attempts.size)
            val rejected = Outbox(temp.root, "pk", "local", scope) { _, _ -> throw Rejected("Denied") }
            assertThrows(Rejected::class.java) { rejected.submit(report) }
            assertFalse(temp.root.walk().any { it.isFile })
        } finally {
            scope.cancel()
        }
    }

    private val box = Mark(Tool.BOX, listOf(PointF(366f, 696f), PointF(24f, 640f)))
    private fun image() = Bitmap.createBitmap(786, 1704, Bitmap.Config.ARGB_8888)

    @Test fun bakeAndCropInDp() {
        assertEquals(report.region?.copy(selector = null), listOf(box).region(size))
        val marks = listOf(box, Mark(Tool.PEN, listOf(PointF(0f, 2f), PointF(5f, 2f))),
            Mark(Tool.ARROW, listOf(PointF(100f, 200f), PointF(55f, 330f))),
            Mark(Tool.TEXT, listOf(PointF(300f, 820f)), "Label"))
        assertEquals(1f, listOf(marks[1]).region(size)?.height)
        assertEquals(846f, marks.region(size)?.height)
        val (png, scale) = image().bake(marks, size)
        assertEquals(2f, scale)
        val bitmap = BitmapFactory.decodeByteArray(png, 0, png.size)
        assertEquals(224, Color.red(bitmap.getPixel(48, 1300)))
        assertEquals(224, Color.red(bitmap.getPixel(602, 1642)))
    }

    @Test fun localIngest() {
        val port = System.getenv("TELLFIX_LOCAL_PORT")?.toInt() ?: return
        val key = checkNotNull(System.getenv("TELLFIX_LOCAL_KEY"))
        val request = File(temp.root, "${UUID.randomUUID()}.upload")
        val previous = Trail()
        val now = System.currentTimeMillis()
        previous.add("screen", "name" to "Checkout", now = now)
        val trail = Trail()
        trail.restore(previous.checkpoint("2.3.0", "45", now),
            Exit(now + 1000, android.app.ApplicationExitInfo.REASON_CRASH, "App crash"), now + 2000)
        val (events, crash) = trail.snapshot(now + 2000, true)
        request.outputStream().use {
            report.copy(screenshot = image().bake(listOf(box), size).first, events = events, crash = crash,
                video = "fake-video".toByteArray()).writeMultipart(it, key, request.nameWithoutExtension)
        }
        val endpoint = "http://127.0.0.1:$port/ingest"
        val id = send(endpoint, request)
        assertEquals(id, send(endpoint, request))
        println("Tellfix local issue $id")
    }
}
