package app.tellfix

import android.app.Activity
import android.app.AlertDialog
import android.app.Application
import android.content.DialogInterface
import android.graphics.*
import android.os.Looper
import android.view.*
import android.widget.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File
import java.time.Duration
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class DiagnosticsTest {
    class CaptureHost : Activity() {
        var captured = false
        var shortcuts = false
        override fun onPointerCaptureChanged(hasCapture: Boolean) { captured = hasCapture }
        override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) { shortcuts = true }
    }

    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val endpoint = "http://127.0.0.1:1/ingest"
    private val client get() = checkNotNull(Tellfix.client)
    @After fun stop() = Tellfix.stop()

    private fun <T> peek(name: String): T? {
        @Suppress("UNCHECKED_CAST")
        return Client::class.java.getDeclaredField(name).apply { isAccessible = true }.get(client) as T?
    }
    private val crash get() = peek<Trail>("context")!!.snapshot(System.currentTimeMillis(), false).second
    private val flow get() = peek<Flow>("flow")
    private fun idle(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
    private fun file(key: String) = File(app.noBackupFilesDir,
        "tellfix-${UUID.nameUUIDFromBytes("$key\u0000$endpoint\u0000${Application.getProcessName()}".toByteArray())}.json")

    private fun await(done: () -> Boolean) {
        val until = System.currentTimeMillis() + 10_000
        while (!done() && System.currentTimeMillis() < until) {
            shadowOf(Looper.getMainLooper()).idle()
            Tellfix.client?.let { peek<List<Activity>>("resumed") }?.lastOrNull()?.window?.decorView?.viewTreeObserver?.dispatchOnDraw()
            Thread.sleep(5)
        }
        assertTrue(done())
    }

    private fun pend(key: String) {
        val now = System.currentTimeMillis()
        file(key).apply { parentFile!!.mkdirs() }.writeText(JSONObject().put("launched", now - 60_000)
            .put("items", JSONArray()).put("version", "1").put("build", "1").put("before", JSONArray())
            .put("pending", JSONObject().put("time", now - 30_000).put("kind", "crash").put("reason", "REASON_CRASH")
                .put("stack", "").put("appVersion", "1").put("build", "1")).toString())
    }

    private fun host(): Activity = Robolectric.buildActivity(Activity::class.java).setup().get().also { size(it) }
    private fun size(host: Activity) {
        host.setContentView(FrameLayout(host))
        host.window.decorView.apply {
            measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY))
            layout(0, 0, 400, 800)
        }
    }

    @Test fun savesARefusalThatMatchesTheDefault() {
        Tellfix.start(app, "refused", TellfixOptions(optIn = true, trail = true, endpoint = endpoint))
        Tellfix.disable()
        Tellfix.start(app, "refused", TellfixOptions(trail = true, endpoint = endpoint))
        assertFalse(Tellfix.isEnabled)
        assertNull(client.trail)
    }

    @Test fun aPendingCrashStillAllowsAScreenshotReport() {
        pend("shot")
        Tellfix.start(app, "shot", TellfixOptions(trigger = Trigger.MANUAL, crashContext = true, endpoint = endpoint))
        host()
        Tellfix.open()
        await { flow != null }
        assertEquals(Step.CHOOSER, flow!!.draft.step)
        assertNotNull(flow!!.draft.image)
        assertNotNull(flow!!.draft.crash)
        Tellfix.dismiss()
        Tellfix.open(Kind.BUG, Bitmap.createBitmap(400, 800, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.MAGENTA) })
        await { flow != null }
        assertEquals(Step.MARKUP, flow!!.draft.step)
        assertEquals(Color.MAGENTA, flow!!.draft.image!!.getPixel(100, 100))
        assertNotNull(crash)
    }

    @Test fun aHookThatRemovesTheCrashSettlesIt() {
        pend("hook")
        Tellfix.start(app, "hook", TellfixOptions(trigger = Trigger.MANUAL, crashContext = true, endpoint = endpoint))
        host()
        Tellfix.beforeSend { it.copy(crash = null) }
        Tellfix.open(Kind.BUG)
        await { flow != null }
        val draft = flow!!.draft
        client.send(draft)
        await { !draft.sending }
        assertEquals(Delivery.Queued, draft.delivery)
        assertNull(crash)
    }

    @Test fun thePromptMovesOnFromASplashScreen() {
        pend("splash")
        Tellfix.start(app, "splash", TellfixOptions(trigger = Trigger.MANUAL, crashPrompt = true, endpoint = endpoint))
        val splash = Robolectric.buildActivity(Activity::class.java).setup()
        await { peek<AlertDialog>("prompt") != null }
        splash.pause()
        val main = host()
        splash.stop().destroy()
        await { peek<AlertDialog>("prompt")?.ownerActivity === main }
        assertEquals(1, ShadowDialog.getShownDialogs().count { it.isShowing })
        peek<AlertDialog>("prompt")!!.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
        await { flow != null }
        // Opened for the crash, so today's screen is not part of it.
        assertNull(flow!!.draft.image)
        assertEquals(Step.COMPOSE, flow!!.draft.step)
        assertNull(peek<AlertDialog>("prompt"))
    }

    @Test fun aPermissionDialogDoesNotEndAReplay() {
        Tellfix.start(app, "pause", TellfixOptions(trigger = Trigger.MANUAL, trail = true, replay = Replay.Rolling(), endpoint = endpoint))
        val host = Robolectric.buildActivity(Activity::class.java).setup()
        client.record()
        fun steps() = String(client.trail!!.snapshot(System.currentTimeMillis() + 1000, true).first!!)
        host.pause()
        idle(700)
        host.resume()
        assertNotNull(peek<ReplayBuffer>("recording"))
        assertFalse(steps().contains("background"))
        host.pause().stop()
        idle(700)
        assertNull(peek<ReplayBuffer>("recording"))
        assertTrue(steps().contains("background"))
    }

    @Test fun forwardsWindowCallbacksWithADefaultBody() {
        val host = Robolectric.buildActivity(CaptureHost::class.java).setup().get()
        Interactions(host, Trail())
        host.window.callback.onPointerCaptureChanged(true)
        host.window.callback.onProvideKeyboardShortcuts(mutableListOf(), null, 0)
        assertTrue(host.captured)
        assertTrue(host.shortcuts)
    }

    @Test fun writesACheckpointOnlyWhenItChanged() {
        val other = File(app.noBackupFilesDir.apply { mkdirs() }, "tellfix-old.json").apply { writeText("{}") }
        other.setLastModified(System.currentTimeMillis() - 2 * 86_400_000)
        val trail = Trail().apply { add("launch") }
        val journal = Journal(app, "idle", endpoint)
        journal.start(trail, true) {}
        await { file("idle").exists() && !other.exists() }
        fun rewritten(): Boolean {
            file("idle").setLastModified(1000)
            journal.flush(trail)
            Thread.sleep(300)
            return file("idle").lastModified() != 1000L
        }
        assertFalse(rewritten())
        trail.add("screen", "name" to "Cart")
        assertTrue(rewritten())
        journal.stop()
    }

    @Test fun replayStartsOnTheFrameShownWhenTheWindowBegan() {
        val buffer = ReplayBuffer(30)
        for (second in 0..35) buffer.add(Frame(second * 1000L, byteArrayOf(second.toByte())))
        val frames = buffer.finish(37_500)
        assertEquals(7, frames.first().png[0].toInt())
        assertEquals(0, frames.first().time)
        assertEquals(500, frames[1].time)
        assertEquals(30_000, frames.last().time)
    }

    @Test fun replayHoldsNoContentAndStopsOnAProtectedScreen() {
        val host = host()
        val root = FrameLayout(host).apply { setBackgroundColor(Color.YELLOW) }
        root.addView(TextView(host).apply {
            text = "4242 4242"
            textSize = 40f
            setTextColor(Color.RED)
            setBackgroundColor(Color.GREEN)
        }, FrameLayout.LayoutParams(300, 100))
        root.addView(LinearLayout(host).apply {
            tellfixMasked = true
            setBackgroundColor(Color.CYAN)
            addView(TextView(host).apply { text = "secret" })
        }, FrameLayout.LayoutParams(300, 100).apply { topMargin = 200 })
        host.setContentView(root)
        host.window.decorView.apply {
            measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY))
            layout(0, 0, 400, 800)
        }
        val buffer = ReplayBuffer(30)
        buffer.sample(host, 0)
        val png = buffer.finish(10).first().png
        val image = BitmapFactory.decodeByteArray(png, 0, png.size)
        val colors = (0 until image.width).flatMap { x -> (0 until image.height).map { image.getPixel(x, it) } }.toSet()
        for (secret in listOf(Color.RED, Color.GREEN, Color.CYAN)) assertFalse(secret in colors)
        assertTrue(Color.BLACK in colors)
        assertTrue(Color.YELLOW in colors)
        host.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        buffer.sample(host, 500)
        assertTrue(buffer.finish(600).isEmpty())
    }
}
