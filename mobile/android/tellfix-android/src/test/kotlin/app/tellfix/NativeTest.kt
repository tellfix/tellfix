package app.tellfix

import android.app.Activity
import android.app.Application
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.text.InputType
import android.view.WindowManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import timber.log.Timber

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NativeTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    @After fun stop() {
        Tellfix.client?.stop()
        Timber.uprootAll()
    }

    @Test fun runtimeStartedAfterResumeAttachesOnlyOnce() {
        val controller = Robolectric.buildActivity(Activity::class.java).setup()
        val activity = controller.get()
        Tellfix.start(app, "late", TellfixOptions(trigger = Trigger.BUTTON))
        Tellfix.attach(activity)
        Tellfix.attach(activity)
        fun buttons() = (activity.window.decorView as android.view.ViewGroup).childCount
        val attached = buttons()
        controller.pause()
        assertEquals(attached - 1, buttons())
        controller.resume()
        assertEquals(attached, buttons())
        Tellfix.stop()
        assertEquals(attached - 1, buttons())
        assertFalse(Tellfix.isEnabled)
    }

    @Test fun preferenceScopedToProjectAndTrustedUri() {
        fun start(key: String) = Tellfix.start(app, key, TellfixOptions(optIn = true))
        start("a")
        assertFalse(Tellfix.isEnabled)
        assertFalse(Tellfix.handle(Uri.parse("mailto:test")))
        assertFalse(Tellfix.handle(Uri.parse("sample://beta?tellfix=yes")))
        assertTrue(Tellfix.handle(Uri.parse("sample://beta?tellfix=on")))
        assertTrue(Tellfix.isEnabled)
        start("b")
        assertFalse(Tellfix.isEnabled)
        start("a")
        assertTrue(Tellfix.isEnabled)
        assertTrue(Tellfix.handle(Uri.parse("sample://beta?tellfix=off")))
        assertFalse(Tellfix.isEnabled)
    }

    @Test fun metadataLogsAndFilter() = runBlocking {
        Tellfix.start(app, "pk")
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val info = activity.metadata("Cart", "sample://cart", Sdk("tellfix-flutter", "1"))
        assertEquals(activity.packageName, info.app.id)
        assertEquals("Cart", info.title)
        assertEquals("Android", info.device.osName)
        assertTrue(info.userAgent.contains("API 34"))
        assertEquals("tellfix-flutter", info.sdk.name)
        assertFalse(activity.declaresMicrophone())
        repeat(25) { Tellfix.log("msg $it") }
        Timber.plant(TellfixTree())
        Timber.w("ignored")
        Timber.e("Payment failed")
        val client = checkNotNull(Tellfix.client)
        val logs = client.logs.snapshot()
        assertEquals(20, logs.size)
        assertEquals("[error] msg 6", logs.first())
        assertTrue(logs.last().contains("Payment failed"))
        Tellfix.beforeSend { null }
        assertEquals(Delivery.Dropped, client.submit(Report(Kind.FEATURE, "Idea", info)))
        Tellfix.clearLogs()
        assertTrue(client.logs.snapshot().isEmpty())
    }

    @Test fun masksSuppliedScreenshotsAndHonorsSecureFlag() = runBlocking {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        val password = EditText(activity).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        }
        val private = TextView(activity).apply { tellfixMasked = true }
        column.addView(password, 100, 100)
        column.addView(private, 100, 100)
        activity.setContentView(column)
        val root = activity.window.decorView
        root.measure(android.view.View.MeasureSpec.makeMeasureSpec(500, android.view.View.MeasureSpec.EXACTLY),
            android.view.View.MeasureSpec.makeMeasureSpec(800, android.view.View.MeasureSpec.EXACTLY))
        root.layout(0, 0, 500, 800)
        val image = Bitmap.createBitmap(500, 800, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.RED) }
        val result = checkNotNull(activity.capture { image })
        for (view in listOf(password, private)) {
            val point = IntArray(2).also(view::getLocationInWindow)
            assertEquals(Color.BLACK, result.getPixel(point[0] + 50, point[1] + 50))
        }
        assertEquals(Color.RED, result.getPixel(300, 300))
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        assertNull(activity.capture { image })
    }

    @Test fun filtersBeforeWireAndDiskAndHonorsHttpStatus() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val requests = mutableListOf<String>()
        server.createContext("/ingest") { exchange ->
            val request = exchange.requestBody.bufferedReader().use { it.readText() }
            requests.add(request)
            val body = """{"error":"App not allowed"}""".toByteArray()
            exchange.sendResponseHeaders(if (requests.size == 1) 403 else 503, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            Tellfix.start(app, "pk_fake", TellfixOptions(endpoint = "http://127.0.0.1:${server.address.port}/ingest"))
            val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
            val client = checkNotNull(Tellfix.client)
            Tellfix.beforeSend { draft -> draft.copy(fields = draft.fields.filter { it.label != "Token" }) }
            val report = Report(Kind.FEATURE, "Feature", activity.metadata(null, null, Sdk()),
                listOf(ReportField("Token", "secret"), ReportField("Plan", "Pro")))
            val directory = File(app.noBackupFilesDir, "tellfix")
            val failure = runCatching { client.submit(report) }.exceptionOrNull()
            assertTrue(failure is Rejected)
            assertEquals("App not allowed", failure?.message)
            assertFalse(directory.walk().any { it.isFile })
            assertEquals(Delivery.Queued, client.submit(report))
            assertEquals(2, requests.size)
            assertTrue(requests.all { "secret" !in it && "Plan" in it })
            assertEquals(requests.last(), directory.walk().single { it.extension == "upload" }.readText())
        } finally {
            server.stop(0)
        }
    }

    @Test fun shakeRequiresThreeSeparateBursts() {
        var opens = 0
        val detector = Shake { opens++ }
        for (ms in listOf(1000L, 1020L, 2000L, 2200L)) detector.sample(ms, floatArrayOf(25f, 0f, 0f))
        assertEquals(0, opens)
        detector.sample(2400L, floatArrayOf(25f, 0f, 0f))
        assertEquals(1, opens)
    }
}
