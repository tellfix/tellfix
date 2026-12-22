package app.tellfix

import android.app.Activity
import android.app.ApplicationExitInfo
import android.view.MotionEvent
import android.widget.EditText
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TrailTest {
    private fun events(trail: Trail, now: Long) =
        JSONObject(String(trail.snapshot(now, true).first!!)).getJSONArray("events")

    @Test fun boundedOldestFirstAndMerged() {
        val trail = Trail()
        repeat(202) { trail.add("screen", "name" to "$it", now = it.toLong()) }
        assertEquals("2", events(trail, 202).getJSONObject(0).getString("name"))
        assertEquals(200, events(trail, 202).length())
        assertEquals(0, events(trail, 300202).length())
        trail.add("scroll", "direction" to "up", now = 400000)
        trail.add("scroll", "direction" to "up", now = 401000)
        trail.add("input", "field" to "address", now = 401500)
        trail.add("log", "message" to "remove", now = 401600)
        trail.clearLogs()
        assertEquals(2, events(trail, 402000).length())
        assertEquals(1000, events(trail, 402000).getJSONObject(0).getInt("at"))
    }

    @Test fun priorAnrSurvivesRelaunchAndExpires() {
        val now = System.currentTimeMillis()
        val previous = Trail()
        previous.add("screen", "name" to "Checkout", now = now + 10)
        val saved = previous.checkpoint("1.2", "34", now + 15)
        val exit = Exit(now + 20, ApplicationExitInfo.REASON_ANR, "blocked", "main\n" + "x".repeat(200000))
        val trail = Trail()
        trail.restore(saved, exit, now + 30)
        val crash = JSONObject(String(trail.snapshot(now + 100, false).second!!))
        assertEquals(80, crash.getInt("at"))
        assertEquals("anr", crash.getString("kind"))
        assertEquals("34", crash.getString("build"))
        assertEquals(150000, crash.getString("stack").length)
        assertNull(trail.snapshot(now + 100, false).first)
        assertEquals("Checkout", events(trail, now + 100).getJSONObject(0).getString("name"))
        val again = Trail()
        again.restore(trail.checkpoint("2", "35", now + 200), null, now + 300)
        assertNotNull(again.snapshot(now + 400, true).second)
        again.consume()
        assertNull(again.snapshot(now + 400, true).second)
        assertNull(trail.snapshot(now + 86400021, true).second)
        assertNull(exit.copy(reason = ApplicationExitInfo.REASON_USER_REQUESTED).context())
        for (code in listOf(ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE))
            assertEquals("crash", exit.copy(reason = code).context()!!.getString("kind"))
    }

    @Test fun consentMaskedViewsAndTypedValues() {
        Tellfix.start(RuntimeEnvironment.getApplication(), "private-test", TellfixOptions(optIn = true, trail = true))
        val host = Robolectric.buildActivity(Activity::class.java).setup().get()
        try {
            assertNull(Tellfix.client?.trail)
            val field = EditText(host).apply { id = android.R.id.edit; contentDescription = "secret name" }
            host.setContentView(field)
            val root = host.window.decorView
            root.measure(1073742224, 1073742624)
            root.layout(0, 0, 400, 800)
            field.requestFocus()
            Tellfix.enable()
            val trail = Tellfix.client!!.trail!!
            fun tap() {
                val point = IntArray(2).also(field::getLocationInWindow)
                for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                    val event = MotionEvent.obtain(10L, 20L, action, point[0] + 10f, point[1] + 10f, 0)
                    host.window.callback.dispatchTouchEvent(event)
                    event.recycle()
                }
            }
            field.tellfixMasked = true
            tap()
            field.setText("secret")
            val masked = events(trail, System.currentTimeMillis()).toString()
            assertFalse(masked.contains("tap"))
            assertFalse(masked.contains("input"))
            field.tellfixMasked = false
            tap()
            field.setText("secret2")
            val visible = events(trail, System.currentTimeMillis()).toString()
            assertTrue(visible, visible.contains("tap"))
            assertTrue(visible, visible.contains("input"))
            assertFalse(visible.contains("secret"))
            Tellfix.disable()
            assertNull(Tellfix.client?.trail)
        } finally { Tellfix.stop() }
    }

    @Test fun replayKeepsOnlyChangesAndEndsAtReportTime() {
        val buffer = ReplayBuffer(30)
        buffer.add(Frame(0, byteArrayOf(1)))
        buffer.add(Frame(21000, byteArrayOf(1)))
        buffer.add(Frame(32000, byteArrayOf(2)))
        assertEquals(listOf(0L, 22000L, 30000L), buffer.finish(40000).map { it.time })
    }
}
