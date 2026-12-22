package app.tellfix.sample.views

import android.app.Dialog
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.os.SystemClock
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.*
import androidx.test.espresso.assertion.ViewAssertions.doesNotExist
import androidx.test.espresso.matcher.ViewMatchers.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.tellfix.*
import app.tellfix.sample.awaitText
import org.hamcrest.Matchers.startsWith
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class FlowTest {
    @Test fun maskedReplayUsesTheNativeEncoder() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            var report: Report? = null
            scenario.onActivity {
                Tellfix.beforeSend { draft -> report = draft; null }
            }
            onView(withContentDescription("Report feedback")).perform(click())
            awaitText("Start masked replay")
            onView(withText("Start masked replay")).perform(click())
            val start = SystemClock.elapsedRealtime()
            onView(withText("Private account")).perform(click())
            scenario.onActivity { Tellfix.setScreen("Cart") }
            // Allow a second sample of the same scene and check that the
            // final still holds until Stop, including on static screens.
            SystemClock.sleep(1200)
            val end = SystemClock.elapsedRealtime()
            onView(withContentDescription("Stop replay")).perform(click())
            awaitText("Masked replay attached. Close to discard.")
            onView(withText("Send report")).perform(click())
            awaitText("Report cancelled.")
            val draft = checkNotNull(report)
            assertNull(draft.screenshot)
            assertEquals("ftyp", String(checkNotNull(draft.video), 4, 4))
            val video = checkNotNull(draft.video)
            scenario.onActivity { activity ->
                val file = java.io.File.createTempFile("replay", ".mp4", activity.cacheDir)
                val reader = MediaMetadataRetriever()
                try {
                    file.writeBytes(video)
                    reader.setDataSource(file.path)
                    val ms = reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong()
                    assertTrue("Video duration $ms ms, expected ${end-start}", kotlin.math.abs(ms - (end-start)) < 800)
                    assertNull(reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO))
                    val frame = checkNotNull(reader.frameAtTime)
                    val point = IntArray(2).also(activity.account::getLocationInWindow)
                    val scale = frame.width.toFloat() / activity.window.decorView.width
                    val pixel = frame.getPixel(((point[0] + activity.account.width / 2) * scale).toInt(),
                        ((point[1] + activity.account.height / 2) * scale).toInt())
                    assertTrue(Color.red(pixel) < 25 && Color.green(pixel) < 25 && Color.blue(pixel) < 25)
                } finally { reader.release(); file.delete() }
            }
            val log = String(checkNotNull(draft.events))
            assertTrue(log.contains("Cart"))
            assertFalse(log.contains("Private account"))
            val items = org.json.JSONObject(log).getJSONArray("events")
            for (i in 0 until items.length()) {
                val event = items.getJSONObject(i)
                if (event.getLong("at") <= end - start) assertNotEquals("tap", event.getString("type"))
            }
        }
    }

    @Test fun floatingButtonScreenshotAndMasks() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            var report: Report? = null
            scenario.onActivity {
                Tellfix.beforeSend { draft ->
                    report = draft
                    null
                }
            }
            onView(withContentDescription("Report feedback")).perform(click())
            awaitText("Screenshot")
            onView(withText("Screenshot")).perform(click())
            onView(withText("Continue")).perform(click())
            onView(withText("Record voice note (up to 2 min)")).check(doesNotExist())
            onView(withText("Send report")).perform(click())
            awaitText("Report cancelled.")
            val draft = checkNotNull(report)
            val png = checkNotNull(draft.screenshot)
            val bitmap = BitmapFactory.decodeByteArray(png, 0, png.size)
            scenario.onActivity { activity ->
                fun center(view: View): Int {
                    val point = IntArray(2).also(view::getLocationInWindow)
                    val scale = bitmap.width.toFloat() / activity.window.decorView.width
                    return bitmap.getPixel(((point[0] + view.width / 2) * scale).toInt(),
                        ((point[1] + view.height / 2) * scale).toInt())
                }
                assertEquals(Color.BLACK, center(activity.account))
                assertEquals(Color.MAGENTA, center(activity.surface))
            }
            assertEquals("u_demo", draft.metadata.identity?.id)
            assertEquals("Pro", draft.fields.single().value)
            assertTrue(draft.metadata.consoleErrors.single().contains("Payment failed"))
            onView(withText("Done")).perform(click())
        }
    }

    @Test fun floatingButtonClearsTheNavigationBar() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            onView(withContentDescription("Report feedback")).check { view, missing ->
                if (missing != null) throw missing
                val root = view.rootView
                val bar = checkNotNull(root.rootWindowInsets).getInsets(WindowInsets.Type.navigationBars()).bottom
                assertTrue("The device shows no navigation bar.", bar > 0)
                val place = IntArray(2).also(view::getLocationInWindow)
                assertTrue(place[1] + view.height <= root.height - bar)
            }
            scenario.onActivity { it.finish() }
        }
    }

    @Test fun rotationKeepsTheMessageAndMarks() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            var report: Report? = null
            Tellfix.beforeSend { draft ->
                report = draft
                null
            }
            onView(withContentDescription("Report feedback")).perform(click())
            awaitText("Screenshot")
            onView(withText("Screenshot")).perform(click())
            onView(withContentDescription(startsWith("Screenshot, 0 marks"))).perform(swipeDown())
            onView(withText("Continue")).perform(click())
            onView(withHint("What went wrong?")).perform(typeText("Half typed"), closeSoftKeyboard())
            scenario.recreate()
            awaitText("Send report")
            onView(withText("Send report")).perform(click())
            awaitText("Report cancelled.")
            assertEquals("Half typed", report?.text)
            assertNotNull(report?.region)
            onView(withText("Done")).perform(click())
        }
    }

    @Test fun protectedDialogDisablesSuppliedCapture() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            lateinit var overlay: Dialog
            scenario.onActivity { activity ->
                overlay = Dialog(activity).apply {
                    setContentView(TextView(context).apply { text = "Private dialog" })
                    window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    show()
                }
            }
            awaitText("Private dialog")
            scenario.onActivity {
                Tellfix.open(Kind.BUG, android.graphics.Bitmap.createBitmap(20, 20, android.graphics.Bitmap.Config.ARGB_8888))
            }
            awaitText("This screen can’t be captured. Open a screen that allows screenshots to report a bug.")
            onView(withText("Close")).perform(click())
            scenario.onActivity { overlay.dismiss() }
        }
    }

    @Test fun protectedScreen() {
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Try a protected screen")).perform(click())
            awaitText("This screen can’t be captured. Open a screen that allows screenshots to report a bug.")
            onView(withText("Screenshot")).check(doesNotExist())
            onView(withText("Close")).perform(click())
        }
    }
}
