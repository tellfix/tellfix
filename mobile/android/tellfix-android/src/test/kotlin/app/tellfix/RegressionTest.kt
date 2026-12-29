package app.tellfix

import android.app.Activity
import android.app.Application
import android.app.Dialog
import android.content.Context
import android.content.pm.ApplicationInfo
import android.graphics.*
import android.os.Bundle
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RegressionTest {
    @get:Rule val temp = TemporaryFolder()
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val scope = CoroutineScope(Job())

    class Host : Activity() {
        override fun onCreate(state: Bundle?) {
            setTheme(android.R.style.Theme_Material_Light_NoActionBar)
            super.onCreate(state)
            setContentView(FrameLayout(this))
        }
    }

    /** What an image loader's hardware bitmap does when drawn in software. */
    class HardwareOnly(context: Context) : View(context) {
        override fun onDraw(canvas: Canvas) {
            if (!canvas.isHardwareAccelerated) throw IllegalArgumentException("Software rendering doesn't support hardware bitmaps")
        }
    }

    @After fun stop() {
        Tellfix.client?.stop()
        scope.cancel()
    }

    private fun views(view: View): List<View> =
        listOf(view) + ((view as? ViewGroup)?.let { group -> (0 until group.childCount).flatMap { views(group.getChildAt(it)) } }.orEmpty())
    private val flow get() = Client::class.java.getDeclaredField("flow").apply { isAccessible = true }.get(Tellfix.client) as Flow?
    private val form get() = views(checkNotNull(flow?.window).decorView)
    private fun button(label: String) = form.filterIsInstance<Button>().first { it.text == label }
    private fun floating(activity: Activity) = views(activity.window.decorView).filterIsInstance<FloatingButton>().singleOrNull()
    private fun idle(ms: Long = 50) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
    private fun host() = Robolectric.buildActivity(Host::class.java).setup()

    private fun open(activity: Activity, kind: Kind? = Kind.FEATURE) {
        Tellfix.open(kind)
        val until = System.currentTimeMillis() + 10000
        while (flow == null && System.currentTimeMillis() < until) {
            idle(20)
            activity.window.decorView.viewTreeObserver.dispatchOnDraw()
            Thread.sleep(5)
        }
        assertNotNull(flow)
    }

    private fun await(done: () -> Boolean) {
        val until = System.currentTimeMillis() + 10000
        while (!done() && System.currentTimeMillis() < until) {
            idle()
            Thread.sleep(5)
        }
        assertTrue(done())
    }

    private fun report(text: String = "Idea"): Report =
        Report(Kind.FEATURE, text, host().get().metadata(null, null, Sdk()))
    private fun outbox(transport: (String, File) -> String) = Outbox(temp.root, "pk", "local", scope, transport)
    private fun files() = temp.root.walk().filter { it.isFile }.toList()

    @Test fun opensAgainAfterOpenAndDismissInOneTurn() {
        Tellfix.start(app, "pk", TellfixOptions(trigger = Trigger.BUTTON))
        val activity = host().get()
        Tellfix.open()
        Tellfix.dismiss()
        idle()
        assertNull(flow)
        assertNotNull(floating(activity))
        open(activity)
    }

    @Test fun startAgainKeepsTheVisibleActivity() {
        Tellfix.start(app, "pk", TellfixOptions(trigger = Trigger.BUTTON))
        val activity = host().get()
        Tellfix.start(app, "other", TellfixOptions(trigger = Trigger.BUTTON))
        assertNotNull(floating(activity))
        open(activity)
    }

    @Test fun rotationKeepsTheDraft() {
        Tellfix.start(app, "pk", TellfixOptions(trigger = Trigger.MANUAL))
        val controller = host()
        open(controller.get())
        form.filterIsInstance<EditText>().single().setText("Half typed")
        form.filterIsInstance<TextView>().first { it.text == "Blocking me" }.performClick()
        controller.recreate()
        idle()
        assertSame(controller.get(), flow?.host)
        assertEquals("Half typed", form.filterIsInstance<EditText>().single().text.toString())
        assertEquals(Importance.CRITICAL, flow?.draft?.importance)
        // Leaving the screen for good still ends it.
        controller.pause().stop().destroy()
        idle()
        assertNull(flow)
    }

    private fun sendWhile(change: (ActivityController<Host>) -> Unit): List<Delivery> {
        Tellfix.start(app, "pk", TellfixOptions(trigger = Trigger.MANUAL, endpoint = "http://127.0.0.1:1/ingest"))
        val gate = CompletableDeferred<Unit>()
        val results = mutableListOf<Delivery>()
        Tellfix.beforeSend {
            gate.await()
            it
        }
        Tellfix.onResult { results.add(it) }
        val controller = host()
        open(controller.get())
        form.filterIsInstance<EditText>().single().setText("Idea")
        button("Send idea").performClick()
        idle()
        change(controller)
        idle()
        gate.complete(Unit)
        await { results.isNotEmpty() }
        assertEquals(1, File(app.noBackupFilesDir, "tellfix").walk().count { it.extension == "upload" })
        return results
    }

    @Test fun rotationWhileSendingShowsTheResult() {
        val results = sendWhile {
            it.recreate()
            idle()
            assertFalse(button("Sending…").isEnabled)
        }
        assertEquals(listOf(Delivery.Queued), results)
        button("Done").performClick()
        idle()
        assertNull(flow)
    }

    @Test fun closingWhileSendingStillSends() {
        val results = sendWhile {
            button("Close").performClick()
            idle()
            assertNull(flow)
        }
        assertEquals(listOf(Delivery.Queued), results)
    }

    @Test fun keepsReportsTheServerCannotTakeNow() {
        val statuses = ArrayDeque(listOf(503, 429, 408, 400))
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/ingest") { exchange ->
            exchange.requestBody.readBytes()
            exchange.sendResponseHeaders(statuses.removeFirst(), -1)
            exchange.close()
        }
        server.start()
        try {
            val queue = Outbox(temp.root, "pk", "http://127.0.0.1:${server.address.port}/ingest", scope)
            assertEquals(Delivery.Queued, queue.submit(report()))
            repeat(2) {
                queue.retry()
                assertEquals(1, files().size)
            }
            queue.retry()
            assertTrue(files().isEmpty())
        } finally {
            server.stop(0)
        }
    }

    // An exception other than IOException from the retry at launch would crash the host app.
    @Test fun aMalformedEndpointQueuesInsteadOfCrashing() {
        for (endpoint in listOf("feedback.example.com/ingest", "https://bad host.invalid/ingest", "")) {
            val queue = Outbox(temp.newFolder(), "pk", endpoint, scope)
            assertEquals(endpoint, Delivery.Queued, queue.submit(report()))
            queue.retry()
        }
    }

    @Test fun newReportDoesNotWaitForOldOnes() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        var offline = true
        val sent = mutableListOf<String>()
        val queue = outbox { _, file ->
            if (offline) throw IOException()
            val text = file.readText()
            if ("OLD" in text) {
                started.countDown()
                release.await(20, TimeUnit.SECONDS)
            }
            synchronized(sent) { sent.add(if ("OLD" in text) "old" else "new") }
            "id"
        }
        queue.submit(report("OLD"))
        offline = false
        val retry = thread { queue.retry() }
        assertTrue(started.await(10, TimeUnit.SECONDS))
        assertEquals(Delivery.Sent("id"), queue.submit(report("NEW")))
        assertEquals(listOf("new"), sent)
        release.countDown()
        retry.join()
        assertEquals(listOf("new", "old"), sent)
        assertTrue(files().isEmpty())
    }

    @Test fun retryLeavesAReportThatIsBeingSent() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        var sends = 0
        val queue = outbox { _, _ ->
            sends++
            started.countDown()
            release.await(20, TimeUnit.SECONDS)
            "id"
        }
        val idea = report()
        val submit = thread { queue.submit(idea) }
        assertTrue(started.await(10, TimeUnit.SECONDS))
        queue.retry()
        release.countDown()
        submit.join()
        assertEquals(1, sends)
    }

    @Test fun oneFailingReportDoesNotHoldBackTheRest() {
        var status = 503
        var bad = ""
        val queue = outbox { _, file -> if (bad.isEmpty() || file.name == bad) throw Busy(status) else "id" }
        repeat(4) { queue.submit(report()) }
        // The first one listed, so the others come after it.
        bad = checkNotNull(checkNotNull(temp.root.listFiles()).single().listFiles()).first().name
        queue.retry()
        assertEquals(listOf(bad), files().map { it.name })
        // A rate limit is about the sender, so nothing else is tried.
        status = 429
        var tries = 0
        val limited = outbox { _, _ ->
            tries++
            throw Busy(status)
        }
        limited.submit(report())
        tries = 0
        limited.retry()
        assertEquals(1, tries)
    }

    @Test fun stalledUploadEnds() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val file = File(temp.root, "x.upload").apply { writeBytes(ByteArray(12_000_000)) }
            val from = System.nanoTime()
            assertThrows(IOException::class.java) { send("http://127.0.0.1:${server.localPort}/ingest", file, limit = 500) }
            assertTrue(System.nanoTime() - from < 10_000_000_000)
        }
    }

    // The emulator test checks this against the device's own bars.
    @Test fun floatingButtonMovesInFromItsOwnEdge() {
        app.applicationInfo.flags = app.applicationInfo.flags or ApplicationInfo.FLAG_SUPPORTS_RTL
        val button = FloatingButton(app)
        button.clear(Rect(70, 48, 0, 96))
        assertEquals(0f, button.translationX)
        assertEquals(-96f, button.translationY)
        button.layoutDirection = View.LAYOUT_DIRECTION_RTL
        button.clear(Rect(70, 48, 0, 96))
        assertEquals(70f, button.translationX)
    }

    private fun View.size(width: Int, height: Int) {
        measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        layout(0, 0, width, height)
    }

    @Test fun masksWhereTheViewWasAndIs() = runBlocking {
        val activity = host().get()
        val secret = View(activity).apply { tellfixMasked = true }
        activity.setContentView(FrameLayout(activity).apply { addView(secret, FrameLayout.LayoutParams(100, 100)) })
        activity.window.decorView.size(500, 800)
        val before = IntArray(2).also(secret::getLocationInWindow)
        val result = checkNotNull(activity.capture {
            Bitmap.createBitmap(500, 800, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.RED) }
                .also { secret.translationY = 300f }
        })
        assertEquals(Color.BLACK, result.getPixel(before[0] + 50, before[1] + 50))
        assertEquals(Color.BLACK, result.getPixel(before[0] + 50, before[1] + 350))
        assertEquals(Color.RED, result.getPixel(300, 700))
    }

    @Test fun coversAnOverlayItCannotDraw() = runBlocking {
        val activity = host().get()
        activity.setContentView(View(activity).apply { setBackgroundColor(Color.RED) })
        activity.window.decorView.size(500, 800)
        val overlay = Dialog(activity).apply {
            setContentView(HardwareOnly(context))
            show()
        }
        checkNotNull(overlay.window).decorView.size(200, 200)
        val result = checkNotNull(activity.capture())
        assertEquals(Color.BLACK, result.getPixel(100, 100))
        assertEquals(Color.RED, result.getPixel(400, 700))
        overlay.dismiss()
    }

    @Test @Config(qualifiers = "w1280dp-h800dp-land-mdpi") fun formIsNarrowOnATablet() {
        Tellfix.start(app, "pk", TellfixOptions(trigger = Trigger.MANUAL))
        open(host().get())
        val root = checkNotNull(flow?.window).decorView.findViewById<ViewGroup>(android.R.id.content).getChildAt(0)
        assertEquals(300, root.paddingLeft)
    }

    @Test fun sweepsOldRecordingsOnly() {
        val now = System.currentTimeMillis()
        for ((name, age) in listOf("tellfix-1.m4a" to 700000L, "tellfix-2.m4a" to 1000L, "song.m4a" to 700000L)) {
            temp.newFile(name).setLastModified(now - age)
        }
        Voice.sweep(temp.root, now)
        assertEquals(setOf("tellfix-2.m4a", "song.m4a"), files().map { it.name }.toSet())
    }
}
